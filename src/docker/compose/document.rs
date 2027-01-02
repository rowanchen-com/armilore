//! Compose YAML and environment are one logical edit with independent revision checks.
use super::{Action, deploy, history, invoke};
use crate::{auth::sha256_hex, config::Layout};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

#[derive(Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ProjectDocument {
    yaml: Option<String>,
    env: Option<String>,
}

fn read(path: &Path) -> Result<Option<String>> {
    use std::{io::Read, os::unix::fs::OpenOptionsExt};
    match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => {
            let meta = file.metadata()?;
            ensure!(
                meta.is_file() && meta.len() <= 256 * 1024,
                "expected a regular Compose file of at most 256 KiB"
            );
            let mut value = String::new();
            file.take(256 * 1024 + 1).read_to_string(&mut value)?;
            ensure!(
                value.len() <= 256 * 1024 && !value.contains('\0'),
                "invalid Compose document"
            );
            Ok(Some(value))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

fn revision(text: Option<&str>) -> String {
    text.map(sha256_hex).unwrap_or_default()
}

impl ProjectDocument {
    pub(super) fn empty(&self) -> bool {
        self.yaml.is_none() && self.env.is_none()
    }

    pub(super) fn load(file: &Path) -> Result<Self> {
        Ok(Self {
            yaml: read(file)?,
            env: read(&file.with_file_name(".env"))?,
        })
    }

    pub(super) async fn service_hash(
        &self,
        file: &Path,
        name: &str,
        service: &str,
    ) -> Result<String> {
        // A review is read-only. Pipe candidate YAML to Compose without leaving
        // a temporary project file, even if the browser aborts the request.
        let yaml = self.text()?;
        let output = super::invoke_document(
            file,
            &file.with_file_name(".env"),
            name,
            &["config", "--hash", service],
            Some(yaml),
        )
        .await?;
        output
            .lines()
            .find_map(|line| {
                let (key, hash) = line.split_once(' ')?;
                (key == service && crate::docker::hex_id(hash)).then(|| hash.to_owned())
            })
            .context("Compose could not confirm this service configuration")
    }

    // Keep comments, anchors, quoting and line endings. Accept a literal edit
    // only when parsing it produces exactly the one requested field change.
    pub(super) fn update_image(&self, service: &str, image: &str, target: &str) -> Result<Self> {
        if image == target {
            return Ok(self.clone());
        }
        let text = self.text()?;
        let mut expected: yaml_serde::Value =
            yaml_serde::from_str(text).map_err(|_| anyhow::anyhow!("invalid Compose YAML"))?;
        ensure!(
            expected["services"][service]["image"].as_str() == Some(image),
            "edit this service's image variable in the project editor"
        );
        expected["services"][service]["image"] = yaml_serde::Value::String(target.to_owned());
        let mut candidate = None;
        for (index, (offset, _)) in text.match_indices(image).enumerate() {
            ensure!(
                index < 32,
                "too many image references; use the project editor"
            );
            let mut next = text.to_owned();
            next.replace_range(offset..offset + image.len(), target);
            ensure!(next.len() <= 256 * 1024, "Compose YAML exceeds 256 KiB");
            if yaml_serde::from_str::<yaml_serde::Value>(&next)
                .is_ok_and(|parsed| parsed == expected)
            {
                ensure!(
                    candidate.is_none(),
                    "ambiguous Compose reference; use the project editor"
                );
                candidate = Some(next);
            }
        }
        Ok(Self {
            yaml: Some(candidate.context("use the project editor to change this image")?),
            env: self.env.clone(),
        })
    }

    pub(super) fn text(&self) -> Result<&str> {
        self.yaml.as_deref().context("project file not found")
    }

    pub(super) fn response(&self) -> Result<Value> {
        let text = self.text()?;
        Ok(json!({"text":text,"revision":sha256_hex(text),
           "dotenv":self.env.as_deref().unwrap_or_default(),"env_revision":revision(self.env.as_deref())}))
    }

    fn check(&self, req: &Action) -> Result<()> {
        ensure!(
            self.yaml.is_some() || self.env.is_none(),
            "an environment file already exists here; review it before creating the project"
        );
        ensure!(
            revision(self.yaml.as_deref()) == req.revision,
            "project changed or already exists; reopen before saving"
        );
        if let Some(expected) = req.env_revision.as_deref() {
            ensure!(
                revision(self.env.as_deref()) == expected,
                "project environment changed; reopen before saving"
            );
        }
        Ok(())
    }
}

// Keep validation next to the project for relative volumes, includes and build contexts.
struct Draft(PathBuf);

impl Draft {
    fn stage(file: &Path, text: &str, suffix: &str) -> Result<Self> {
        let draft =
            Self(file.with_file_name(format!(".armilore-{}.{}", uuid::Uuid::new_v4(), suffix)));
        crate::ops::write_atomic(&draft.0, text.as_bytes())?;
        Ok(draft)
    }
}
impl Drop for Draft {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

// For a new directory, Compose must also see service-level env_file: .env
// at its final relative path. --env-file alone only supplies interpolation.
struct NewProject {
    path: PathBuf,
    published: bool,
}

impl NewProject {
    async fn publish(dir: &Path, req: &Action) -> Result<()> {
        let parent = dir.parent().context("invalid Compose directory")?;
        fs::create_dir_all(parent)?;
        let path = parent.join(format!(".armilore-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path)?;
        let mut draft = Self {
            path,
            published: false,
        };
        let yaml = draft.path.join("compose.yaml");
        let env = draft.path.join(".env");
        crate::ops::write_atomic(&yaml, req.yaml.as_bytes())?;
        if let Some(text) = &req.dotenv {
            crate::ops::write_atomic(&env, text.as_bytes())?;
        }
        invoke(&yaml, &env, &req.target, &["config", "--quiet"]).await?;
        crate::ops::rename_exclusive(&draft.path, dir)?;
        draft.published = true;
        Ok(())
    }
}

impl Drop for NewProject {
    fn drop(&mut self) {
        if self.published {
            return;
        }
        let _ = fs::remove_file(self.path.join(".env"));
        let _ = fs::remove_file(self.path.join("compose.yaml"));
        let _ = fs::remove_dir(&self.path);
    }
}

fn replace_file(path: &Path, from: Option<&str>, to: Option<&str>) -> Result<()> {
    ensure!(
        read(path)?.as_deref() == from,
        "Compose file changed outside the panel; reload before continuing"
    );
    if from != to {
        match to {
            Some(text) => crate::ops::write_atomic(path, text.as_bytes())?,
            None => fs::remove_file(path)?,
        }
    }
    Ok(())
}

impl ProjectDocument {
    pub(super) fn replace(&self, file: &Path, next: &Self) -> Result<()> {
        ensure!(
            ProjectDocument::load(file)? == *self,
            "Compose project changed; reopen before saving"
        );
        let env = file.with_file_name(".env");
        replace_file(&env, self.env.as_deref(), next.env.as_deref())?;
        if let Err(error) = replace_file(file, self.yaml.as_deref(), next.yaml.as_deref()) {
            if self.env != next.env {
                replace_file(&env, next.env.as_deref(), self.env.as_deref())
                    .with_context(|| format!("could not restore .env after: {error}"))?;
            }
            return Err(error);
        }
        Ok(())
    }

    // Validate interpolation before publishing. If service-level env_file is
    // involved, also validate the exact on-disk pair before any deployment.
    async fn stage(&self, file: &Path, name: &str, env_change: bool) -> Result<bool> {
        let draft = Draft::stage(
            file,
            self.yaml.as_deref().context("missing Compose YAML")?,
            "yaml",
        )?;
        let env = file.with_file_name(".env");
        let env_draft = env_change
            .then(|| Draft::stage(file, self.env.as_deref().unwrap_or_default(), "env"))
            .transpose()?;
        let dotenv = env_draft
            .as_ref()
            .map_or(env.as_path(), |item| item.0.as_path());
        let mut args = vec!["config", "--quiet"];
        // Includes and extends can reference .env even when the main YAML does not.
        // Let Compose resolve those service files against the final pair below.
        if env_change {
            args.push("--no-env-resolution");
        }
        invoke(&draft.0, dotenv, name, &args).await?;
        Ok(env_change)
    }
}

pub(super) fn archive(layout: &Layout, file: &Path, req: &Action) -> Result<String> {
    let previous = ProjectDocument::load(file)?;
    previous.check(req)?;
    ensure!(previous.yaml.is_some(), "missing Compose file");
    history::record(layout, &req.target, "archive", &previous)?;
    previous.replace(file, &ProjectDocument::default())?;
    Ok(format!(
        "{}: compose.yaml and project environment archived; volumes and other files retained",
        req.target
    ))
}

pub(super) async fn save(
    layout: &Layout,
    file: &Path,
    req: &Action,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    publish("compose.validating".into());
    let previous = ProjectDocument::load(file)?;
    previous.check(req)?;
    let dir = file.parent().context("invalid Compose directory")?;
    let next = ProjectDocument {
        yaml: Some(req.yaml.clone()),
        env: if req.remove_dotenv {
            None
        } else {
            req.dotenv.clone().or_else(|| previous.env.clone())
        },
    };
    let apply = req.action == "compose.apply";
    if !dir.try_exists()? {
        NewProject::publish(dir, req).await?;
    } else if next != previous {
        let verify = next
            .stage(file, &req.target, next.env != previous.env)
            .await?;
        if previous.yaml.is_some() {
            history::record(
                layout,
                &req.target,
                if apply { "deploy" } else { "edit" },
                &previous,
            )?;
        }
        publish("compose.writing".into());
        previous.replace(file, &next)?;
        if verify
            && let Err(error) = invoke(
                file,
                &file.with_file_name(".env"),
                &req.target,
                &["config", "--quiet"],
            )
            .await
        {
            publish("compose.restoring".into());
            next.replace(file, &previous).with_context(|| {
                format!("could not restore configuration after validation failed: {error}")
            })?;
            return Err(error);
        }
    }
    ensure!(
        ProjectDocument::load(file)? == next,
        "files changed outside the panel after save; verify the project"
    );
    if !apply {
        return Ok("Compose configuration saved".to_string());
    }
    publish("compose.deploying".into());
    if let Err(error) = deploy(file, req, publish).await {
        if previous.yaml.is_some() && next != previous {
            publish("compose.restoring".into());
            next.replace(file, &previous).with_context(|| {
                format!("deployment failed and configuration could not be restored: {error}")
            })?;
            return Err(error.context(
                "previous Compose configuration restored; check container state before redeploying",
            ));
        }
        return Err(error.context(
            "Compose configuration retained; check container state and retry deployment",
        ));
    }
    Ok(format!(
        "{}: configuration saved and deployment ready",
        req.target
    ))
}
