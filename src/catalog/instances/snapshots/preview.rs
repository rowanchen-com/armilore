//! Compare a verified snapshot with the current installation. Paths in the archive are
//! labels only. A Compose draft goes through the ordinary reconfiguration queue.
use super::{
    AppState, ContainerAdvancedConfig, InstalledAppConfig, Kind, compose_dir, compose_files,
    compose_revision, storage,
};
use anyhow::{Context, Result};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

fn parameters(
    params: &BTreeMap<String, String>,
    advanced: &ContainerAdvancedConfig,
) -> Result<String> {
    #[derive(Serialize)]
    struct Settings<'a> {
        params: &'a BTreeMap<String, String>,
        advanced: &'a ContainerAdvancedConfig,
    }
    Ok(serde_json::to_string_pretty(&Settings {
        params,
        advanced,
    })?)
}

#[derive(Serialize)]
pub(crate) struct Preview {
    revision: String,
    archive_revision: String,
    version: String,
    problem: Option<&'static str>,
    files: Vec<Diff>,
    compose: Option<ComposeDraft>,
}

#[derive(Serialize)]
struct Diff {
    path: String,
    before: Option<String>,
    after: Option<String>,
    changed: bool,
}

#[derive(Serialize)]
struct ComposeDraft {
    params: BTreeMap<String, String>,
    advanced: ContainerAdvancedConfig,
    docker_compose: String,
}

pub(crate) fn inspect(state: &AppState, cfg: &InstalledAppConfig, name: &str) -> Result<Preview> {
    let (saved, mut archived, archive_revision) = storage::load(state, cfg, name)?;
    let (mut live, revision, checked) = if saved.kind == Kind::Compose {
        let current = compose_files(state, cfg)?;
        let revision = compose_revision(state, cfg, &current)?;
        (current, revision, false)
    } else {
        crate::catalog::workbench::recovery_source(state, cfg)?.context("unsupported workbench")?
    };
    let mut problem = None;
    let mut compose = None;
    if saved.kind == Kind::Compose {
        let dir = compose_dir(state, cfg)?;
        let base = dir.join("docker-compose.yml");
        let env = dir.join(".env");
        let extra = dir.join("docker-compose.override.yml");
        if let (Some(params), Some(mut advanced), Some(yaml)) =
            (saved.params, saved.advanced, archived.get(&base))
            && archived.contains_key(&env)
            && archived
                .keys()
                .all(|p| p == &base || p == &env || p == &extra)
        {
            let label = std::path::PathBuf::from("parameters.json");
            live.insert(label.clone(), parameters(&cfg.params, &cfg.advanced)?);
            let archived_parameters = parameters(&params, &advanced)?;
            // The runner otherwise keeps the live file when neither side is a custom template.
            advanced.edit_compose |= *yaml != cfg.raw_compose || live.get(&base) != Some(yaml);
            compose = Some(ComposeDraft {
                params,
                advanced,
                docker_compose: yaml.clone(),
            });
            archived.insert(label, archived_parameters);
        } else {
            problem = Some("layout");
        }
    } else if !live.keys().eq(archived.keys()) {
        problem = Some("layout");
    }
    if saved.version != cfg.version && (!checked || cfg.service_status == "stopped") {
        problem = Some("version");
    }
    let paths: BTreeSet<_> = live.keys().chain(archived.keys()).cloned().collect();
    let files: Vec<_> = paths
        .into_iter()
        .map(|path| {
            let before = live.remove(&path);
            let after = archived.remove(&path);
            let changed = before != after;
            Diff {
                path: path.to_string_lossy().into_owned(),
                before: before.filter(|_| changed),
                after: after.filter(|_| changed),
                changed,
            }
        })
        .collect();
    if problem.is_none() && !files.iter().any(|file| file.changed) {
        problem = Some("same");
    }
    Ok(Preview {
        revision,
        archive_revision,
        version: cfg.version.clone(),
        problem,
        files,
        compose: compose.filter(|_| problem.is_none()),
    })
}
