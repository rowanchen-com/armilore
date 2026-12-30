//! Validate local inputs before invoking Compose. The manifest contains only
//! their aggregate digest. Environment values stay out of previews and logs.
use super::{ProjectDocument, Value, hash};
use anyhow::{Context, Result, ensure};
use std::{
    collections::BTreeMap,
    path::{Component, Path},
};

pub(super) fn relative(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('$')
        && Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

pub(super) struct Source {
    pub yaml: Value,
    pub digest: String,
    pub doc: ProjectDocument,
}

impl Source {
    pub(super) async fn load(file: &Path) -> Result<Self> {
        let path = file.to_owned();
        tokio::task::spawn_blocking(move || Self::read(&path)).await?
    }

    fn read(file: &Path) -> Result<Self> {
        let doc = ProjectDocument::load(file)?;
        let yaml: Value = yaml_serde::from_str(doc.text()?)
            .map_err(|_| anyhow::anyhow!("cannot read Compose source"))?;
        ensure!(
            ["include", "secrets", "configs", "<<"]
                .iter()
                .all(|k| yaml[*k].is_null()),
            "use a self-contained Compose file without external configs, secrets or includes"
        );
        if let Some(networks) = yaml["networks"].as_object() {
            ensure!(
                networks
                    .values()
                    .all(|v| v["external"].is_null() && v["name"].is_null()),
                "shared networks need an explicit migration"
            );
        }

        let root = file
            .parent()
            .context("missing project directory")?
            .canonicalize()?;
        let mut inputs = BTreeMap::new();
        for (service, spec) in yaml["services"]
            .as_object()
            .context("missing Compose services")?
        {
            ensure!(
                [
                    "extends",
                    "volumes_from",
                    "build",
                    "develop",
                    "provider",
                    "<<"
                ]
                .iter()
                .all(|k| spec[*k].is_null()),
                "use self-contained image services for portable backup: {service}"
            );
            if let Some(files) = spec.get("env_file") {
                let one = std::slice::from_ref(files);
                let files = files.as_array().map(Vec::as_slice).unwrap_or(one);
                for env in files {
                    let f = env
                        .as_str()
                        .or_else(|| env["path"].as_str())
                        .context("invalid env_file")?;
                    ensure!(relative(f), "keep {service} env_file inside the project");
                    let path = root.join(f);
                    ensure!(
                        path.canonicalize()? == path && path.is_file(),
                        "use a regular project file for {service} env_file"
                    );
                    if let std::collections::btree_map::Entry::Vacant(entry) = inputs.entry(f) {
                        entry.insert(crate::backups::snapshots::digest(&path)?);
                    }
                }
            }
        }
        let digest = hash(&(&doc, inputs))?;
        Ok(Self { yaml, digest, doc })
    }
}
