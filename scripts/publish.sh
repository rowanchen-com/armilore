#!/usr/bin/env bash
# Only the final Actions job has write access. Never move a stable tag.
set -euo pipefail
: "${GH_REPO:?}" "${GH_TOKEN:?}" "${TAG:?}" "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}" "${BUILD_ID:?}"
api="repos/$GH_REPO"
version=$(sed -n 's/^version = "\([^"]*\)"$/\1/p' Cargo.toml | head -1)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$BUILD_ID" =~ ^[1-9][0-9]*$ ]]
[[ "$MODE" == new || "$MODE" == refresh ]]
files=(armilore-linux-amd64 armilore-linux-arm64 install.sh SHA256SUMS.txt)
cmp install.sh dist/install.sh
cd dist
sha256sum armilore-linux-amd64 armilore-linux-arm64 install.sh | cmp - SHA256SUMS.txt

[[ "$TAG" == "v$version" ]]
title="Armilore $TAG"

previous_sha=$(gh api "$api/git/matching-refs/tags/$TAG" \
  --jq ".[] | select(.ref == \"refs/tags/$TAG\") | .object.sha")
if [[ "$MODE" == refresh ]]; then
  [[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_REF" == refs/heads/main && -n "$previous_sha" ]]
  [[ $(gh api "$api/git/ref/heads/main" --jq .object.sha) == "$GITHUB_SHA" ]] || {
    echo '::error::main has advanced since this run started.'
    exit 1
  }
elif [[ -n "$previous_sha" ]]; then
  # Resolve annotated tags as well as lightweight tags.
  tagged=$(gh api "$api/commits/$TAG" --jq .sha)
  [[ "$tagged" == "$GITHUB_SHA" ]] || { echo "::error::$TAG already points to $tagged"; exit 1; }
fi

url="$GITHUB_SERVER_URL/$GH_REPO"
notes=$(printf 'Linux amd64 / arm64 · [Build #%s](%s/actions/runs/%s) · [Commit %s](%s/commit/%s)\n\n<!-- armilore-build %s %s %s -->' \
  "$BUILD_ID" "$url" "$BUILD_ID" "${GITHUB_SHA:0:12}" "$url" "$GITHUB_SHA" "$version" "$BUILD_ID" "$GITHUB_SHA")
if [[ -n "${SUMMARY:-}" ]]; then notes+=$'\n\n'"$SUMMARY"; fi

if [[ "$MODE" == refresh ]]; then
  id=$(gh api "$api/releases/latest" | jq -er --arg tag "$TAG" 'select(.tag_name == $tag and .immutable != true) | .id')
  notes+=$'\n\n<!-- armilore-downloads -->\n'"保留 $TAG 原标签。GitHub 自动生成的源码归档对应原标签，请使用[本次构建源码]($url/archive/$GITHUB_SHA.tar.gz)。"
  notes+=$'\n\n升级前请备份重要数据。面板服务会短暂重启。\n\n~~~bash\n'
  notes+="curl -fsSLo armilore-install.sh $url/releases/latest/download/install.sh && bash armilore-install.sh --upgrade --channel stable"
  notes+=$'\n~~~'
elif ! id=$(gh release view "$TAG" --json databaseId --jq .databaseId); then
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
declare -A old=()
count=0
for file in "${files[@]}"; do
  old[$file]=$(jq -r --arg f "$file" '.[] | select(.name == $f) | .id' <<< "$existing")
  if [[ -n "${old[$file]}" ]]; then
    ((count+=1))
  fi
done
if [[ "$MODE" == refresh ]]; then
  (( count == ${#files[@]} )) || { echo "::error::Expected all four published downloads"; exit 1; }
  jq -e '.draft == false and .immutable != true' <<< "$release" >/dev/null
  last=$(jq -r '.body // ""' <<< "$release" | awk '$1=="<!--" && $2=="armilore-build" {print $4; exit}')
  if [[ -n "$last" ]] && [[ ! "$last" =~ ^[0-9]+$ || "$BUILD_ID" -le "$last" ]]; then
    echo "::error::Select a newer build than #$last."
    exit 1
  fi
elif (( count == ${#files[@]} )) && [[ $(jq -r .draft <<< "$release") == false ]]; then
  echo "::notice::$TAG is published. Leaving the existing assets intact."
  exit 0
else
  (( count == 0 )) || { echo "::error::Refusing to overwrite partial stable assets"; exit 1; }
  # Keep the notes when the maintainer created the release in the GitHub UI.
  if [[ $(jq -r .draft <<< "$release") == false ]]; then
    notes+=$'\n\n'"$(jq -r '.body // ""' <<< "$release")"
    title=$(jq -r '.name // .tag_name' <<< "$release")
  fi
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
      if [[ -n "${old[$file]}" ]] && jq -e --arg name "previous-$stamp-$file" \
          'any(.[]; .name == $name)' <<< "$rows" >/dev/null; then
        rename "${old[$file]}" "$file" || echo "::error::Restore previous-$stamp-$file to $file"
      fi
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
  if [[ -n "${old[$file]}" ]]; then rename "${old[$file]}" "previous-$stamp-$file"; fi
  rename "${staged[$file]}" "$file"
done
rows=$(assets)
for file in "${files[@]}"; do
  jq -e --arg name "$file" --argjson id "${staged[$file]}" \
    'any(.[]; .id == $id and .name == $name and .state == "uploaded")' <<< "$rows" >/dev/null
done
if [[ "$MODE" == refresh ]]; then
  [[ $(gh api "$api/git/ref/tags/$TAG" --jq .object.sha) == "$previous_sha" ]]
  gh api -X PATCH "$api/releases/$id" -f body="$notes" --silent
else
  gh api -X PATCH "$api/releases/$id" -f name="$title" -f body="$notes" \
    -f target_commitish="$GITHUB_SHA" -F draft=false -F prerelease=false -f make_latest=true --silent
fi
committed=1
for file in "${files[@]}"; do
  if [[ -n "${old[$file]}" ]]; then remove "${old[$file]}"; fi
done
printf 'Published [%s](%s/releases/tag/%s) from [Build #%s](%s/actions/runs/%s)\n' \
  "$title" "$url" "$TAG" "$BUILD_ID" "$url" "$BUILD_ID" >> "$GITHUB_STEP_SUMMARY"
