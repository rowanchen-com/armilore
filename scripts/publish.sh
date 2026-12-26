#!/usr/bin/env bash
# Only the final Actions job has write access. Never move a stable tag.
set -euo pipefail
: "${GH_REPO:?}" "${GH_TOKEN:?}" "${TAG:?}" "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}"
api="repos/$GH_REPO"
version=$(sed -n 's/^version = "\([^"]*\)"$/\1/p' Cargo.toml | head -1)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
files=(armilore-linux-amd64 armilore-linux-arm64 install.sh SHA256SUMS.txt)
cd dist
sha256sum --strict -c SHA256SUMS.txt

[[ "$TAG" == "v$version" ]]
title="Armilore $TAG"

previous_sha=$(gh api "$api/git/matching-refs/tags/$TAG" \
  --jq ".[] | select(.ref == \"refs/tags/$TAG\") | .object.sha")
if [[ -n "$previous_sha" ]]; then
  # Resolve annotated tags as well as lightweight tags.
  tagged=$(gh api "$api/commits/$TAG" --jq .sha)
  [[ "$tagged" == "$GITHUB_SHA" ]] || { echo "::error::$TAG already points to $tagged"; exit 1; }
fi

url="$GITHUB_SERVER_URL/$GH_REPO"
notes=$(printf 'Linux amd64 / arm64 · [Build #%s](%s/actions/runs/%s) · [Commit %s](%s/commit/%s)\n\n<!-- armilore-build %s %s %s -->' \
  "$GITHUB_RUN_ID" "$url" "$GITHUB_RUN_ID" "${GITHUB_SHA:0:12}" "$url" "$GITHUB_SHA" "$version" "$GITHUB_RUN_ID" "$GITHUB_SHA")

if ! id=$(gh release view "$TAG" --json databaseId --jq .databaseId); then
  gh release create "$TAG" --draft --target "$GITHUB_SHA" --title "$title" --notes "$notes"
  id=$(gh release view "$TAG" --json databaseId --jq .databaseId)
fi
[[ "$id" =~ ^[0-9]+$ ]]
release=$(gh api "$api/releases/$id")
jq -e --arg tag "$TAG" '.tag_name == $tag and .prerelease == false' <<< "$release" >/dev/null

assets() { gh api "$api/releases/$id/assets?per_page=100" --paginate --slurp | jq -ce 'add // []'; }
rename() { gh api -X PATCH "$api/releases/assets/$1" -f name="$2" --silent; }
remove() { gh api -X DELETE "$api/releases/assets/$1" --silent || echo "::warning::Check release asset $1"; }
existing=$(assets)
count=0
for file in "${files[@]}"; do
  if jq -e --arg f "$file" 'any(.[]; .name == $f)' <<< "$existing" >/dev/null; then
    ((count+=1))
  fi
done
if (( count == ${#files[@]} )) && [[ $(jq -r .draft <<< "$release") == false ]]; then
  echo "::notice::$TAG is published. Leaving the existing assets intact."
  exit 0
fi
(( count == 0 )) || { echo "::error::Refusing to overwrite partial stable assets"; exit 1; }
# Keep the notes when the maintainer created the release in the GitHub UI.
if [[ $(jq -r .draft <<< "$release") == false ]]; then
  notes=$(jq -r '.body // ""' <<< "$release")
  title=$(jq -r '.name // .tag_name' <<< "$release")
fi
stamp="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
declare -A staged=()
committed=0
finish() {
  local rc=$? file rows nid
  trap - EXIT
  set +e
  if (( !committed )); then
    rows=$(assets) || { echo "::error::Review $TAG after failed upload $stamp"; exit 1; }
    for file in "${files[@]}"; do
      nid=${staged[$file]:-}
      if [[ -z "$nid" ]]; then
        nid=$(jq -r --arg n "pending-$stamp-$file" '.[] | select(.name == $n) | .id' <<< "$rows")
      fi
      if [[ -n "$nid" ]]; then remove "$nid"; fi
    done
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 143' TERM INT
for file in "${files[@]}"; do ln "$file" "pending-$stamp-$file"; done
gh release upload "$TAG" "pending-$stamp-"*
rows=$(assets)
for file in "${files[@]}"; do
  digest=$(sha256sum "$file")
  staged[$file]=$(jq -er --arg n "pending-$stamp-$file" --arg d "sha256:${digest%% *}" \
    '.[] | select(.name == $n and .state == "uploaded" and .digest == $d) | .id' <<< "$rows")
done
for file in "${files[@]}"; do
  rename "${staged[$file]}" "$file"
done
gh api -X PATCH "$api/releases/$id" -f name="$title" -f body="$notes" \
  -f target_commitish="$GITHUB_SHA" -F draft=false -F prerelease=false -f make_latest=true --silent
committed=1
printf 'Published [%s](%s/releases/tag/%s)\n' "$title" "$url" "$TAG" >> "$GITHUB_STEP_SUMMARY"
