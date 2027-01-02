//! Private per-instance configuration recovery, separate from data backups.
//! A manifest supplies bytes and identity, never a destination for a write.
mod preview;
mod storage;
pub(crate) use preview::inspect;
pub(crate) use storage::{library, list_kind};

use crate::{
    catalog::{ContainerAdvancedConfig, InstalledAppConfig, workbench},
    ops,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

pub(crate) type Files = BTreeMap<PathBuf, String>;
pub(in crate::catalog) const MAX_FILE: u64 = 16 * 1024 * 1024;

/// Compose parameters and mounted files have independent revisions and restore paths.
#[derive(Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    #[default]
    Compose,
    Workbench,
}

#[derive(Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Origin {
    #[default]
    Upgrade,
    Manual,
    Edit,
    Reconfigure,
    Restore,
}

#[derive(Serialize, Deserialize)]
struct Instance {
    #[serde(default)]
    kind: Kind,
    install_id: i64,
    id: String,
    instance_name: String,
    deployment: String,
    version: String,
    installed_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    params: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    advanced: Option<ContainerAdvancedConfig>,
}

impl Instance {
    fn from(cfg: &InstalledAppConfig, kind: Kind) -> Self {
        let compose = kind == Kind::Compose;
        Self {
            kind,
            install_id: cfg.install_id,
            id: cfg.id.clone(),
            instance_name: cfg.instance_name.clone(),
            deployment: cfg.deployment.clone(),
            version: cfg.version.clone(),
            installed_at: cfg.installed_at,
            params: compose.then(|| cfg.params.clone()),
            advanced: compose.then(|| cfg.advanced.clone()),
        }
    }
    fn check(&self, cfg: &InstalledAppConfig) -> Result<()> {
        ensure!(
            self.install_id == cfg.install_id
                && self.id == cfg.id
                && self.instance_name == cfg.instance_name
                && self.deployment == cfg.deployment
                && self.installed_at == cfg.installed_at,
            "snapshot belongs to a different installation"
        );
        Ok(())
    }
}

pub(crate) fn config(state: &AppState, install_id: i64) -> Result<InstalledAppConfig> {
    let cfg = state
        .catalog
        .load_installed_config(install_id)?
        .context("installation not found")?;
    ensure!(
        cfg.deployment == "container",
        "expected a Compose application"
    );
    Ok(cfg)
}

pub(crate) fn read_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .with_context(|| format!("cannot read {}", path.display()))?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.nlink() == 1 && meta.len() <= limit,
        "invalid configuration file {}",
        path.display()
    );
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(limit.saturating_add(1)).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 == meta.len()
            && ops::metadata_unchanged(&meta, &path.symlink_metadata()?)?,
        "configuration changed while reading"
    );
    Ok(bytes)
}

pub(in crate::catalog) fn compose_dir(
    state: &AppState,
    cfg: &InstalledAppConfig,
) -> Result<PathBuf> {
    instance_dir(state, &cfg.instance_name)
}

pub(in crate::catalog) fn instance_dir(state: &AppState, name: &str) -> Result<PathBuf> {
    let root = state.layout.docker_dir.join("apps");
    let dir = root.join(name);
    ensure!(
        crate::docker::project_name(name)
            && state.layout.docker_dir.symlink_metadata()?.is_dir()
            && root.symlink_metadata()?.is_dir()
            && dir.symlink_metadata()?.is_dir(),
        "invalid application directory"
    );
    Ok(dir)
}

pub(crate) fn compose_files(state: &AppState, cfg: &InstalledAppConfig) -> Result<Files> {
    let dir = compose_dir(state, cfg)?;
    let mut paths = vec![dir.join("docker-compose.yml"), dir.join(".env")];
    let extra = dir.join("docker-compose.override.yml");
    ensure!(!extra.is_symlink(), "invalid Compose override");
    if extra.try_exists()? {
        paths.push(extra);
    }
    let mut files = Files::new();
    for path in paths {
        let body = String::from_utf8(read_file(&path, MAX_FILE)?)?;
        ensure!(
            files.insert(path, body).is_none(),
            "duplicate configuration path"
        );
    }
    Ok(files)
}

fn compose_revision(state: &AppState, cfg: &InstalledAppConfig, files: &Files) -> Result<String> {
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(&(
        Instance::from(cfg, Kind::Compose),
        state.catalog.management_key(&cfg.id, cfg.install_id)?,
        &cfg.raw_compose,
        &cfg.docker_compose,
    ))?);
    for (path, body) in files {
        for value in [path.as_os_str().as_encoded_bytes(), body.as_bytes()] {
            digest.update((value.len() as u64).to_be_bytes());
            digest.update(value);
        }
    }
    Ok(hex::encode(digest.finalize()))
}

/// Distinguish files changed outside the panel from the last accepted template.
/// Compute the revision before preparing the draft, so queue validation uses the
/// same persisted parameters as the initial read.
pub(crate) struct ComposeView {
    pub revision: String,
    pub external: Option<String>,
    pub image_tag: Option<String>,
    pub pinned: bool,
}
pub(crate) fn compose_view(state: &AppState, cfg: &InstalledAppConfig) -> Result<ComposeView> {
    let mut files = compose_files(state, cfg)?;
    let revision = compose_revision(state, cfg, &files)?;
    let expected = if cfg.advanced.edit_compose {
        &cfg.docker_compose
    } else {
        &cfg.raw_compose
    };
    let dir = compose_dir(state, cfg)?;
    let mut tags = files
        .get(&dir.join(".env"))
        .context("missing environment")?
        .lines()
        .filter_map(|line| line.strip_prefix("APP_IMAGE_TAG="));
    let image_tag = tags
        .next()
        .filter(|_| tags.next().is_none())
        .map(str::to_owned);
    let pinned = files
        .get(&dir.join("docker-compose.override.yml"))
        .is_some_and(|body| {
            body.lines()
                .any(|line| line.trim_start().starts_with("image: armilore-restore/"))
        });
    let yaml = files
        .remove(&dir.join("docker-compose.yml"))
        .context("missing Compose file")?;
    let external = (yaml != *expected).then_some(yaml);
    Ok(ComposeView {
        revision,
        external,
        image_tag,
        pinned,
    })
}

pub(crate) fn capture(
    state: &AppState,
    install_id: i64,
    origin: Origin,
    task_id: Option<i64>,
    expected: Option<&str>,
) -> Result<PathBuf> {
    let cfg = config(state, install_id)?;
    let files = compose_files(state, &cfg)?;
    if let Some(revision) = expected {
        ensure!(
            compose_revision(state, &cfg, &files)? == revision,
            "Compose files or parameters changed, reopen the application settings"
        );
    }
    if origin == Origin::Upgrade
        && let Some((mounted, _, _)) = workbench::recovery_source(state, &cfg)?
    {
        storage::write(state, &cfg, Kind::Workbench, origin, task_id, &mounted)?;
    }
    storage::write(state, &cfg, Kind::Compose, origin, task_id, &files)
}

pub(crate) fn create(state: &AppState, cfg: &InstalledAppConfig, kind: Kind) -> Result<()> {
    let files = match kind {
        Kind::Compose => compose_files(state, cfg)?,
        Kind::Workbench => {
            workbench::recovery_source(state, cfg)?
                .context("unsupported workbench")?
                .0
        }
    };
    storage::write(state, cfg, kind, Origin::Manual, None, &files)?;
    Ok(())
}

pub(in crate::catalog) fn before_edit(
    state: &AppState,
    install_id: i64,
    origin: Origin,
    files: &Files,
) -> Result<()> {
    let cfg = config(state, install_id)?;
    storage::write(state, &cfg, Kind::Workbench, origin, None, files)?;
    Ok(())
}

pub(in crate::catalog) fn restore_files(
    state: &AppState,
    id: i64,
    name: &str,
    revision: &str,
    live: &Files,
    checked: bool,
) -> Result<Files> {
    let cfg = config(state, id)?;
    let (saved, files, stamp) = storage::load(state, &cfg, name)?;
    ensure!(stamp == revision, "snapshot changed since preview");
    ensure!(
        saved.kind == Kind::Workbench,
        "expected a mounted configuration snapshot"
    );
    ensure!(
        saved.version == cfg.version || checked,
        "cannot restore across unchecked versions"
    );
    ensure!(
        files.keys().eq(live.keys()),
        "configuration layout changed since snapshot"
    );
    Ok(files)
}
