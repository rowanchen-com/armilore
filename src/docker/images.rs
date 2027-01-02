//! Image operations use immutable IDs for cleanup and stream archives outside the JSON channel.
mod archive;
pub(super) mod check;
pub(super) mod commit;
use super::{
    Action, append_pairs,
    cli::{self, Streams},
    hex_id, image, run,
    storage::source,
    transfer, valid_name,
};
use crate::config::Layout;
use anyhow::{Context, Result, bail, ensure};
pub(crate) use archive::load_verified;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
use tokio::process::Command;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct ImageOptions {
    path: String,
    filename: String,
    sha256: String,
    dockerfile: String,
    dockerfile_path: String,
    build_args: Vec<String>,
    labels: Vec<String>,
    no_cache: bool,
    pull: bool,
    author: String,
    comment: String,
    pause: Option<bool>,
}

impl ImageOptions {
    fn validate_archive(&self) -> Result<()> {
        ensure!(
            valid_name(&self.filename) && self.filename.ends_with(".tar"),
            "expected a .tar filename"
        );
        ensure!(
            self.path.is_empty() || valid_path(&self.path),
            "select an absolute destination directory"
        );
        Ok(())
    }
}

pub(crate) fn image_paths(kind: &str, layout: &Layout) -> Option<Value> {
    matches!(kind, "images" | "containers" | "compose").then(
        || json!({"docker":layout.docker_dir,"backup":layout.backup_dir,"sites":layout.sites_dir,"commit":true}),
    )
}

pub(crate) async fn search_images(term: &str) -> Result<Vec<Value>> {
    ensure!(
        term.len() <= 128
            && term
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && term
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/_-".contains(&c)),
        "invalid Docker Hub query"
    );
    let data = run(
        &["search", "--limit", "25", "--format", "{{json .}}", term],
        20,
        256 * 1024,
    )
    .await?;
    Ok(super::rows(&data)?
        .into_iter()
        .filter(|v| v["Name"].as_str().is_some_and(image))
        .collect())
}

fn check_tag(reference: &str) -> Result<()> {
    let (repo, tag) = reference
        .rsplit_once(':')
        .context("specify an explicit repository:tag")?;
    let repository = regex_automata::meta::Regex::new(concat!(
        r"^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*:[0-9]{1,5}/)?",
        r"[a-z0-9]+(?:(?:[._/]|__|-+)[a-z0-9]+)*$"
    ))?;
    ensure!(
        (1..=255).contains(&repo.len())
            && repository.is_match(repo)
            && !hex_id(repo)
            && (1..=128).contains(&tag.len())
            && !tag.starts_with(['-', '.'])
            && tag
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "use a lowercase repository and an explicit image tag"
    );
    if let Some((_, port)) = repo.split_once(':') {
        ensure!(
            port.split('/')
                .next()
                .and_then(|s| s.parse::<u16>().ok())
                .is_some_and(|n| n > 0),
            "invalid registry port"
        );
    }
    Ok(())
}

pub(super) fn tag_reference(value: &str) -> Result<String> {
    let reference = if value
        .rsplit('/')
        .next()
        .is_some_and(|last| last.contains(':'))
    {
        value.to_owned()
    } else {
        format!("{value}:latest")
    };
    check_tag(&reference)?;
    Ok(reference)
}

pub(super) async fn tag_image(image: &str, reference: &str) -> Result<String> {
    let reference = tag_reference(reference)?;
    let id = run(
        &["image", "inspect", "--format", "{{.Id}}", image],
        15,
        1024,
    )
    .await?;
    ensure!(digest(&id), "invalid source image ID");
    let existing = run(
        &["image", "ls", "--quiet", "--no-trunc", &reference],
        15,
        1024,
    )
    .await?;
    ensure!(existing.is_empty(), "the target tag is already in use");
    run(&["image", "tag", &id, &reference], 30, 1024).await?;
    let tagged = run(
        &["image", "inspect", "--format", "{{.Id}}", &reference],
        15,
        1024,
    )
    .await?;
    ensure!(tagged == id, "the image tag could not be verified");
    Ok(reference)
}

pub(super) fn digest(s: &str) -> bool {
    s.strip_prefix("sha256:").is_some_and(hex_id)
}
async fn references() -> Result<HashMap<String, u64>> {
    let ids = run(
        &["container", "ls", "-aq", "--no-trunc"],
        15,
        4 * 1024 * 1024,
    )
    .await?;
    let ids = ids.lines().collect::<Vec<_>>();
    ensure!(ids.iter().all(|id| hex_id(id)), "unexpected container ID");
    let mut usage = HashMap::new();
    for chunk in ids.chunks(64) {
        let mut args = vec!["container", "inspect", "--format", "{{.Image}}"];
        args.extend_from_slice(chunk);
        let refs = run(&args, 15, 64 * 1024).await?;
        ensure!(
            refs.lines().count() == chunk.len(),
            "incomplete container inventory"
        );
        for id in refs.lines() {
            ensure!(digest(id), "unexpected container image ID");
            *usage.entry(id.to_string()).or_default() += 1;
        }
    }
    Ok(usage)
}
async fn dangling() -> Result<HashSet<String>> {
    let ids = run(
        &[
            "image",
            "ls",
            "--filter",
            "dangling=true",
            "--quiet",
            "--no-trunc",
        ],
        15,
        8 * 1024 * 1024,
    )
    .await?;
    ensure!(ids.lines().all(digest), "unexpected dangling image ID");
    Ok(ids.lines().map(str::to_owned).collect())
}

pub(super) async fn annotate(items: &mut [Value]) {
    // A concurrent container removal can invalidate inspect. Unknown usage must never mean zero.
    let (Ok(usage), candidates) = tokio::join!(references(), dangling()) else {
        return;
    };
    for row in items {
        let Some(id) = row["ID"].as_str().filter(|s| digest(s)) else {
            continue;
        };
        let count = usage.get(id).copied().unwrap_or_default();
        let dangling_id = count == 0
            && candidates.as_ref().is_ok_and(|ids| ids.contains(id))
            && row["Repository"] == "<none>"
            && row["Tag"] == "<none>";
        row["Usage"] = json!(count);
        if candidates.is_ok() {
            row["Dangling"] = json!(dangling_id);
        }
    }
}

fn valid_path(value: &str) -> bool {
    value.len() <= 4096 && Path::new(value).is_absolute() && !value.chars().any(char::is_control)
}

impl Action {
    pub(crate) fn uploaded_archive(name: String) -> Self {
        Self {
            action: "image.load".into(),
            target: name,
            ..Self::default()
        }
    }
    pub(super) fn validate_image(&self) -> Result<Vec<String>> {
        let opts = &self.image_options;
        ensure!(
            opts.sha256.is_empty() || (self.action == "image.load" && hex_id(&opts.sha256)),
            "expected an archive SHA-256 for image.load"
        );
        let mut args = vec![];
        if self.action == "container.commit" {
            commit::validate(self)?;
            return Ok(args);
        }
        if self.action == "image.prune" {
            ensure!(
                self.target == "system" && self.confirm == "image.prune",
                "confirm image cleanup"
            );
            let mut unique = HashSet::new();
            ensure!(
                (1..=100).contains(&self.targets.len())
                    && self.targets.iter().all(|s| digest(s) && unique.insert(s)),
                "select 1 to 100 unique dangling image IDs"
            );
            return Ok(args);
        }
        ensure!(
            self.confirm == self.target && self.targets.is_empty(),
            "confirm the exact image operation target"
        );
        match self.action.as_str() {
            "image.load" => ensure!(
                valid_path(&opts.path)
                    && Path::new(&opts.path).file_name().and_then(|v| v.to_str())
                        == Some(self.target.as_str()),
                "select an image archive by absolute path"
            ),
            "image.save" => {
                ensure!(image(&self.target), "invalid image reference");
                ensure!(
                    self.revision.is_empty() || digest(&self.revision),
                    "invalid source image ID"
                );
                opts.validate_archive()?;
            }
            "image.build" => {
                ensure!(
                    image(&self.target) && !self.target.contains('@') && valid_path(&opts.path),
                    "expected a tag and an absolute build context"
                );
                ensure!(
                    (!opts.dockerfile.trim().is_empty()
                        && opts.dockerfile.len() <= 256 * 1024
                        && !opts.dockerfile.contains('\0')
                        && opts.dockerfile_path.is_empty())
                        || (opts.dockerfile.is_empty() && valid_path(&opts.dockerfile_path)),
                    "choose Dockerfile text (up to 256 KiB) or a file in the project"
                );
                args.extend(["build".into(), "--tag".into(), self.target.clone()]);
                self.append_platform(&mut args)?;
                append_pairs(&mut args, "--build-arg", &opts.build_args)?;
                append_pairs(&mut args, "--label", &opts.labels)?;
                if opts.no_cache {
                    args.push("--no-cache".into());
                }
                if opts.pull {
                    args.push("--pull".into());
                }
            }
            _ => bail!("unknown image operation"),
        }
        Ok(args)
    }
    pub(super) async fn execute_image(
        &self,
        layout: &Layout,
        args: &[String],
        remote: bool,
        publish: &(dyn Fn(String) + Sync),
    ) -> Result<String> {
        let opts = &self.image_options;
        match self.action.as_str() {
            "container.commit" => commit::execute(self, layout, remote, publish).await,
            "image.pull" | "image.push" => {
                let progress = transfer::Transfer::new(publish);
                let args = args.iter().map(String::as_str).collect::<Vec<_>>();
                let result = cli::execute(
                    Command::new("docker"),
                    &args,
                    900,
                    64 * 1024,
                    Streams::Text(""),
                    Some(&progress),
                )
                .await?;
                Ok([result.out, result.err].join("\n").trim().to_owned())
            }
            "image.prune" => {
                super::compose::rollout::protection::prune(layout, &self.targets)?;
                let usage = references().await?;
                let candidates = dangling().await?;
                ensure!(
                    self.targets
                        .iter()
                        .all(|id| !usage.contains_key(id) && candidates.contains(id)),
                    "images changed since preview; refresh before cleanup"
                );
                let mut args = vec!["image", "rm", "--no-prune"];
                args.extend(self.targets.iter().map(String::as_str));
                run(&args, 120, 64 * 1024).await
            }
            "image.load" => {
                archive::load_path(
                    layout,
                    &source(layout, &opts.path, remote, true)?,
                    &opts.sha256,
                    publish,
                )
                .await
            }
            "image.save" => {
                let path = archive::destination(layout, &opts.path, &opts.filename, remote)?;
                let expected = (!self.revision.is_empty()).then_some(self.revision.as_str());
                let saved = archive::save(&path, &self.target, expected, publish).await?;
                Ok(format!("[docker export] {}", json!(saved)))
            }
            "image.build" => {
                let context = source(layout, &opts.path, remote, false)?;
                ensure!(context.is_dir(), "build context is not a directory");
                let mut args = args.to_vec();
                args.push("--file".into());
                if opts.dockerfile_path.is_empty() {
                    args.push("-".into());
                } else {
                    let path = source(layout, &opts.dockerfile_path, remote, false)?;
                    ensure!(
                        path.starts_with(&context) && path.is_file(),
                        "Dockerfile must be a file within the build context"
                    );
                    args.push(path.to_str().context("invalid Dockerfile path")?.into());
                }
                args.push(context.to_str().context("invalid project path")?.into());
                let args = args.iter().map(String::as_str).collect::<Vec<_>>();
                let mut cmd = Command::new("docker");
                cmd.env("BUILDKIT_PROGRESS", "plain");
                let progress = transfer::Transfer::build(publish);
                let result = cli::execute(
                    cmd,
                    &args,
                    900,
                    64 * 1024,
                    Streams::Script(&opts.dockerfile),
                    Some(&progress),
                )
                .await?;
                Ok([result.out, result.err].join("\n").trim().to_owned())
            }
            _ => bail!("unknown image action"),
        }
    }
}
