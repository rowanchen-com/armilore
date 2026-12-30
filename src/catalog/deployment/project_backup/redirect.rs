//! Recover mounted data into new sources. Only rewrite a source when the
//! declaration, resolved Docker mount and destination agree.
use super::{Receipt, Storage, coverage, inspect, receipt::Active, snapshots};
use crate::docker::project_storage::Mount;
use crate::ops::bounded_output;
use anyhow::{Context, Result, ensure};
use std::{collections::BTreeMap, path::Path};
use yaml_serde::Value;

pub(crate) struct Redirect {
    pub yaml: String,
    pub sources: Vec<String>,
    pub volumes: BTreeMap<String, String>,
    expected: Vec<Mount>,
}

fn declaration(item: &Value) -> Option<(&str, &str)> {
    if let Some(short) = item.as_str() {
        let mut parts = short.split(':');
        return Some((parts.next()?, parts.next()?));
    }
    Some((item["source"].as_str()?, item["target"].as_str()?))
}

fn volume_source(config: &Value, key: &str, instance: &str) -> Result<String> {
    let entry = config["volumes"]
        .get(key)
        .context("missing named volume declaration")?;
    if let Some(name) = entry["name"].as_str() {
        return Ok(name.to_owned());
    }
    if entry["external"].as_bool() == Some(true) {
        return Ok(key.to_owned());
    }
    Ok(format!("armilore-{instance}_{key}"))
}

impl Storage {
    pub(crate) fn redirect(&self, dir: &Path, instance: &str, suffix: &str) -> Result<Redirect> {
        let bytes = snapshots::read_file(&dir.join("docker-compose.yml"), snapshots::MAX_FILE)?;
        let mut config: Value = yaml_serde::from_slice(&bytes)?;
        let services = config["services"]
            .as_mapping()
            .context("missing Compose services")?;
        ensure!(
            services.len() == 1 && config.get("include").is_none(),
            "expected a single self-contained service"
        );
        let service = services
            .keys()
            .next()
            .and_then(Value::as_str)
            .context("missing service name")?
            .to_owned();
        let mut entries = config["services"][service.as_str()]["volumes"]
            .as_sequence()
            .context("declare persistent mounts in the Compose service")?
            .clone();
        let mut expected = self.mounts.clone();
        let mut sources = Vec::new();
        let mut replacements = BTreeMap::new();
        for (index, extra) in self.extras.iter().enumerate() {
            let new = if extra.volume {
                format!("armilore-restore-{suffix}-{index}")
            } else {
                format!(".armilore-data-{suffix}-{index}")
            };
            for target in &extra.targets {
                let mut found = entries
                    .iter_mut()
                    .filter(|v| declaration(v).is_some_and(|(_, t)| t == target));
                let item = found
                    .next()
                    .context("each external mount needs an explicit source and target")?;
                ensure!(found.next().is_none(), "ambiguous mount at {target}");
                let (key, _) = declaration(item).context("missing mount declaration")?;
                let key = key.to_owned();
                let active = expected
                    .iter_mut()
                    .find(|m| {
                        m.target == *target && m.source == extra.source && m.volume == extra.volume
                    })
                    .context("mount does not match archive")?;
                if extra.volume {
                    ensure!(
                        volume_source(&config, &key, instance)? == extra.source,
                        "named volume differs from Compose declaration at {target}"
                    );
                    replacements.insert(key, new.clone());
                } else {
                    ensure!(
                        key == extra.source && !key.contains('$'),
                        "declare external data directories as literal absolute paths at {target}"
                    );
                    if let Some(short) = item.as_str() {
                        let tail = &short[key.len()..];
                        *item = Value::String(format!("./{new}{tail}"));
                    } else {
                        item["source"] = Value::String(format!("./{new}"));
                    }
                }
                active.source = new.clone();
            }
            sources.push(new);
        }
        config["services"][service.as_str()]["volumes"] = Value::Sequence(entries);
        for (key, new) in replacements {
            config["volumes"][key.as_str()] =
                yaml_serde::to_value(serde_json::json!({"external":true,"name":new}))?;
        }
        let yaml = yaml_serde::to_string(&config)?;
        crate::catalog::actions::validate_compose_yaml(&yaml)?;
        Ok(Redirect {
            yaml,
            sources,
            volumes: BTreeMap::new(),
            expected,
        })
    }
}

impl Redirect {
    fn verify(&self, root: &Path, storage: &Storage) -> Result<()> {
        ensure!(
            storage.extras.len() == self.volumes.len()
                && storage
                    .extras
                    .iter()
                    .all(|v| v.volume && self.volumes.get(&v.source) == Some(&v.revision)),
            "restored volume identity changed before attachment"
        );
        let mut expected = self.expected.clone();
        for mount in &mut expected {
            if !mount.volume && !Path::new(&mount.source).is_absolute() {
                mount.source = root
                    .join(&mount.source)
                    .to_str()
                    .context("invalid project path")?
                    .to_owned();
            }
        }
        ensure!(
            storage.mounts == expected,
            "Docker did not attach the restored data at the expected destinations"
        );
        Ok(())
    }
}

fn compose(instance: &str, root: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("docker");
    cmd.current_dir(root)
        .args([
            "compose",
            "-p",
            &format!("armilore-{instance}"),
            "--project-directory",
        ])
        .arg(root)
        .args([
            "-f",
            "docker-compose.yml",
            "-f",
            "docker-compose.override.yml",
            "--env-file",
            ".env",
        ]);
    cmd
}

// Keep this state local to the directory transaction. A failed preflight must
// never recreate a container, nor may rollback replace an unrelated one.
#[derive(Default)]
pub(crate) struct Switch {
    requested: std::cell::Cell<bool>,
    replacement: std::cell::OnceCell<String>,
}

impl Switch {
    pub(crate) fn requested(&self) -> bool {
        self.requested.get()
    }
}

// Even a project without external volumes needs a new stopped container
// to apply the restored environment, labels and project-local bind paths.
#[derive(Clone, Copy)]
pub(crate) enum Attachment<'a> {
    Restore(Option<&'a Redirect>),
    Rollback,
}

impl Receipt {
    pub(crate) async fn check_compose(&self, instance: &str, root: &Path) -> Result<()> {
        let image =
            bounded_output(compose(instance, root).args(["config", "--images"]), 15).await?;
        let mut check = tokio::process::Command::new("docker");
        check.args(["image", "inspect", "--format", "{{.Id}}", &image]);
        ensure!(
            bounded_output(&mut check, 10).await? == self.image_id,
            "Compose recovery image changed"
        );
        Ok(())
    }

    // Resolve relative binds only after exchanging the project directory.
    pub(crate) async fn recreate(
        &self,
        instance: &str,
        root: &Path,
        attachment: Attachment<'_>,
        before: &Active,
        state: &crate::state::AppState,
        switch: &Switch,
    ) -> Result<Storage> {
        let current = inspect(&self.container, instance).await?;
        if let Some(live) = &current {
            ensure!(
                live.image_id == self.image_id
                    && matches!(live.status.as_str(), "created" | "exited"),
                "container changed or started while restoring"
            );
            match (
                matches!(attachment, Attachment::Restore(_)),
                live.container_id == before.id,
            ) {
                (true, _) => ensure!(
                    live.container_id == before.id && live.started_at == before.started_at,
                    "container changed before mount switch"
                ),
                (false, true) => {
                    let storage = coverage(state, instance, &live.container_id, root).await?;
                    ensure!(storage == before.storage, "original mount identity changed");
                    return Ok(storage);
                }
                (false, false) => ensure!(
                    switch.replacement.get() == Some(&live.container_id),
                    "another container appeared during recovery, leaving it untouched"
                ),
            }
        } else {
            ensure!(
                matches!(attachment, Attachment::Rollback),
                "original container no longer available"
            );
        }
        self.check_compose(instance, root).await?;
        switch.requested.set(true);
        bounded_output(
            compose(instance, root).args([
                "up",
                "--no-start",
                "--no-build",
                "--force-recreate",
                "--pull",
                "never",
            ]),
            120,
        )
        .await
        .context("could not recreate stopped application")?;
        let live = inspect(&self.container, instance)
            .await?
            .context("missing restored container")?;
        ensure!(
            live.image_id == self.image_id && matches!(live.status.as_str(), "created" | "exited"),
            "restored container is not stopped on the original image"
        );
        if matches!(attachment, Attachment::Restore(_)) {
            ensure!(
                live.container_id != before.id
                    && switch.replacement.set(live.container_id.clone()).is_ok(),
                "Compose did not replace the container"
            );
        }
        let storage = coverage(state, instance, &live.container_id, root).await?;
        match attachment {
            Attachment::Restore(Some(plan)) => plan.verify(root, &storage)?,
            Attachment::Restore(None) => ensure!(
                self.storage.matches(&storage),
                "restored project mount paths differ from the archive"
            ),
            Attachment::Rollback => ensure!(
                storage == before.storage,
                "could not recover previous storage attachments"
            ),
        }
        Ok(storage)
    }
}
