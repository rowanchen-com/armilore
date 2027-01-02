//! Raw edits and tuning share one revision, one verification and one rollback.
use super::{ConfigCheck, Target, fastcgi, hooks, overrides::Overrides, paths, tuning};
use crate::catalog::instances::snapshots::{self, Files, Origin};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fmt,
    path::{Path, PathBuf},
};

const MAX_FILE: usize = 2 * 1024 * 1024;

#[derive(Debug)]
pub(crate) struct RevisionConflict;

impl fmt::Display for RevisionConflict {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("configuration changed on disk, review the latest files before saving")
    }
}

impl std::error::Error for RevisionConflict {}

pub(crate) enum Change {
    Restore {
        name: String,
        archive_revision: String,
    },
    Files {
        primary: Option<String>,
        secondary: Option<String>,
        global: Option<String>,
    },
    Tune(BTreeMap<String, String>),
}

#[derive(Default)]
pub(super) struct Snapshot {
    pub primary: String,
    pub secondary: String,
    pub global: Option<(PathBuf, String)>,
    pub revision: String,
    pub overrides: Overrides,
}

impl Snapshot {
    fn files(&self, primary: &Path, secondary: Option<&Path>) -> Files {
        let mut files = Files::from([(primary.to_path_buf(), self.primary.clone())]);
        if let Some(path) = secondary {
            files.insert(path.to_path_buf(), self.secondary.clone());
        }
        if let Some((path, content)) = &self.global {
            files.insert(path.clone(), content.clone());
        }
        for file in &self.overrides.files {
            files.insert(file.path.clone(), file.before.clone());
        }
        files
    }
}

pub(in crate::catalog) fn recovery_source(
    state: &AppState,
    cfg: &crate::catalog::InstalledAppConfig,
) -> Result<Option<(Files, String, bool)>> {
    let Some(selected) = paths::resolve(state, &cfg.id, cfg.install_id)? else {
        return Ok(None);
    };
    ensure!(
        selected.version == cfg.version && selected.name == cfg.instance_name,
        RevisionConflict
    );
    let (primary, secondary, _) = selected.paths(state)?;
    let current = snapshot(state, &selected, &primary, secondary.as_deref())?;
    Ok(Some((
        current.files(&primary, secondary.as_deref()),
        current.revision,
        selected.spec.config_check.is_some(),
    )))
}

pub(super) fn read(path: &Path) -> Result<String> {
    Ok(String::from_utf8(snapshots::read_file(
        path,
        MAX_FILE as u64,
    )?)?)
}

pub(super) fn snapshot(
    state: &AppState,
    selected: &Target,
    primary: &Path,
    secondary: Option<&Path>,
) -> Result<Snapshot> {
    ensure!(secondary != Some(primary), "duplicate configuration path");
    let main = read(primary).with_context(|| format!("cannot read {}", primary.display()))?;
    let other = secondary
        .map(|p| read(p).with_context(|| format!("cannot read {}", p.display())))
        .transpose()?
        .unwrap_or_default();
    let overrides = Overrides::load(primary, secondary, &selected.spec)?;
    let global = if let Some(path) = selected.global_config(state)? {
        ensure!(
            path != primary
                && Some(path.as_path()) != secondary
                && overrides.files.iter().all(|file| file.path != path),
            "duplicate global configuration path"
        );
        let content = read(&path)?;
        Some((path, content))
    } else {
        None
    };
    let mut digest = Sha256::new();
    let schema = serde_json::to_vec(&(&selected.spec.tune_fields, &selected.spec.tune_overrides))?;
    digest.update(selected.id.to_be_bytes());
    for bytes in [
        schema.as_slice(),
        selected.version.as_bytes(),
        selected.container_name.as_bytes(),
        selected.archive.as_os_str().as_encoded_bytes(),
        primary.as_os_str().as_encoded_bytes(),
        main.as_bytes(),
        secondary
            .unwrap_or(Path::new(""))
            .as_os_str()
            .as_encoded_bytes(),
        other.as_bytes(),
    ] {
        digest.update((bytes.len() as u64).to_be_bytes());
        digest.update(bytes);
    }
    for (path, content) in global.iter().map(|(path, content)| (path, content)).chain(
        overrides
            .files
            .iter()
            .map(|file| (&file.path, &file.before)),
    ) {
        for bytes in [path.as_os_str().as_encoded_bytes(), content.as_bytes()] {
            digest.update((bytes.len() as u64).to_be_bytes());
            digest.update(bytes);
        }
    }
    Ok(Snapshot {
        overrides,
        primary: main,
        secondary: other,
        global,
        revision: hex::encode(digest.finalize()),
    })
}

// Use the same lock order as lifecycle tasks. Resolve after locking so a concurrent
// upgrade cannot swap the active instance between selection and validation.
struct Edit {
    selected: Target,
    _app: tokio::sync::OwnedMutexGuard<()>,
    _checkout: crate::catalog::CheckoutRead,
    _deployment: Vec<tokio::sync::OwnedMutexGuard<()>>,
}

async fn begin_edit(
    state: &AppState,
    app_id: &str,
    version: &str,
    install_id: i64,
) -> Result<Edit> {
    let app = crate::ops::lock_resource(&format!("app:{app_id}")).await;
    let checkout = crate::catalog::checkout_lock().read().await;
    let selected = paths::resolve(state, app_id, install_id)?.context("unsupported workbench")?;
    ensure!(selected.version == version, RevisionConflict);
    let deployment = crate::catalog::instances::deployment_locks(None, true).await;
    Ok(Edit {
        selected,
        _app: app,
        _checkout: checkout,
        _deployment: deployment,
    })
}

/// A stopped container can be repaired, but cannot execute a check until it starts.
async fn defer_reload(selected: &Target) -> Result<bool> {
    let live = selected.inspect().await?;
    match live.status.as_str() {
        "running" => Ok(false),
        "exited" | "created" if !selected.fastcgi() => Ok(true),
        "exited" | "created" => {
            bail!("start FastCGI before saving so its configuration can be tested")
        }
        _ => bail!("container state does not allow configuration edits"),
    }
}

pub(crate) async fn save_configuration(
    state: &AppState,
    install_id: i64,
    version: &str,
    revision: &str,
    change: Change,
) -> Result<bool> {
    let package = super::instance_package(state, install_id)?;
    let app_id = package.as_str();
    let edit = begin_edit(state, app_id, version, install_id).await?;
    let selected = &edit.selected;
    let reload_pending = defer_reload(selected).await?;
    let (primary, secondary, _) = selected.paths(state)?;
    let mut before = snapshot(state, selected, &primary, secondary.as_deref())?;
    ensure!(revision == before.revision, RevisionConflict);
    let live = before.files(&primary, secondary.as_deref());
    let origin = if matches!(&change, Change::Restore { .. }) {
        Origin::Restore
    } else {
        Origin::Edit
    };
    let mut next_global = None;
    let (main, other) = match change {
        Change::Files {
            primary,
            secondary: extra,
            global,
        } => {
            ensure!(
                primary.is_some() || extra.is_some() || global.is_some(),
                "select a configuration file"
            );
            ensure!(
                global.is_none() || before.global.is_some(),
                "no global configuration file"
            );
            next_global = global;
            ensure!(
                extra.is_none() || secondary.is_some(),
                "no secondary configuration file"
            );
            (
                primary.unwrap_or_else(|| before.primary.clone()),
                extra.unwrap_or_else(|| before.secondary.clone()),
            )
        }
        Change::Restore {
            name,
            archive_revision,
        } => {
            let mut saved = snapshots::restore_files(
                state,
                install_id,
                &name,
                &archive_revision,
                &live,
                !reload_pending && selected.spec.config_check.is_some(),
            )?;
            for file in &mut before.overrides.files {
                file.after = saved.remove(&file.path).context("missing override file")?;
            }
            if let Some((path, _)) = &before.global {
                next_global = Some(saved.remove(path).context("missing global configuration")?);
            }
            let main = saved
                .remove(&primary)
                .context("missing primary configuration")?;
            let extra = secondary
                .as_ref()
                .map(|p| saved.remove(p).context("missing secondary configuration"))
                .transpose()?
                .unwrap_or_default();
            (main, extra)
        }
        Change::Tune(mut values) => {
            ensure!(
                values.values().all(|s| !s.contains(['\r', '\n', '\0'])),
                "invalid multiline configuration value"
            );
            ensure!(
                values
                    .keys()
                    .all(|key| before.overrides.available(&selected.spec, key)),
                "configured tuning section is not available"
            );
            if selected.fastcgi() {
                fastcgi::validate_inputs(&values)?;
            }
            before.overrides.apply_changes(&mut values);
            if values.is_empty() {
                (before.primary.clone(), before.secondary.clone())
            } else {
                tuning::apply_tune_changes(
                    &before.primary,
                    &before.secondary,
                    &values,
                    &selected.spec,
                )?
            }
        }
    };
    if selected.fastcgi() {
        ensure!(
            selected.spec.config_check == Some(ConfigCheck::TestReload),
            "missing FastCGI configuration check"
        );
        fastcgi::validate_limits(&main, &other)?;
    }
    let mut changes = vec![(primary.as_path(), before.primary.as_str(), main.as_str())];
    if let (Some((path, content)), Some(next)) = (&before.global, &next_global) {
        changes.push((path.as_path(), content.as_str(), next.as_str()));
    }
    if let Some(path) = secondary.as_deref() {
        changes.push((path, before.secondary.as_str(), other.as_str()));
    }
    changes.extend(before.overrides.files.iter().map(|file| {
        (
            file.path.as_path(),
            file.before.as_str(),
            file.after.as_str(),
        )
    }));
    changes.retain(|(_, original, new)| original != new);
    let site_changes = if selected.capabilities.iter().any(|c| c == "web.nginx")
        && selected.spec.config_check == Some(ConfigCheck::TestReload)
        && tuning::extract_tune(&before.primary, &before.secondary, &selected.spec)
            .get("proxy_read_timeout")
            != tuning::extract_tune(&main, &other, &selected.spec).get("proxy_read_timeout")
    {
        crate::sites::apply::prepare_proxy_timeouts(state, app_id, install_id)?
    } else {
        Vec::new()
    };
    changes.extend(
        site_changes
            .iter()
            .map(|(path, original, new)| (path.as_path(), original.as_str(), new.as_str())),
    );
    ensure!(!changes.is_empty(), "no configuration changes");
    for (_, _, new) in &changes {
        ensure!(
            new.len() <= MAX_FILE && !new.contains('\0'),
            "invalid configuration file or size"
        );
        ensure!(!new.trim().is_empty(), "refusing to clear configuration");
    }
    let paths: Vec<_> = changes.iter().map(|(path, _, _)| *path).collect();
    let mut pending = PendingEdit {
        backup: crate::ops::FileBackup::capture_existing(&paths)?,
        pending: true,
    };
    let mut writes = Vec::with_capacity(changes.len());
    for (path, original, new) in changes {
        ensure!(
            pending.backup.matches_original(path, original.as_bytes()),
            RevisionConflict
        );
        writes.push((path, new.as_bytes()));
    }
    let copy = state.clone();
    tokio::task::spawn_blocking(move || snapshots::before_edit(&copy, install_id, origin, &live))
        .await??;
    // Snapshot writes and pruning can span a concurrent manual edit or an added
    // override. Re-read the complete configuration just before the first write.
    selected.paths(state)?;
    ensure!(
        snapshot(state, selected, &primary, secondary.as_deref())?.revision == revision,
        RevisionConflict
    );
    for (path, original, _) in &site_changes {
        ensure!(read(path)? == *original, RevisionConflict);
    }
    let mut reload_attempted = false;
    let result = async {
        pending.backup.apply_writes(&writes)?;
        if !reload_pending && let Some(policy) = selected.spec.config_check {
            selected.run(state, hooks::Action::Test).await?;
            if policy == ConfigCheck::TestReload {
                crate::sites::apply::check_provider_sites(state, app_id, install_id).await?;
                reload_attempted = true;
                selected.run(state, hooks::Action::Reload).await?;
            }
        }
        Ok::<(), anyhow::Error>(())
    }
    .await;
    pending.pending = false;
    if let Err(err) = result {
        if let Err(restore) = pending.backup.rollback() {
            bail!("{err}; cannot restore the previous configuration: {restore}");
        }
        if reload_attempted {
            let restore = async {
                selected.run(state, hooks::Action::Test).await?;
                crate::sites::apply::check_provider_sites(state, app_id, install_id).await?;
                selected.run(state, hooks::Action::Reload).await
            }
            .await;
            if let Err(reload) = restore {
                bail!(
                    "{err}; files restored but the previous configuration could not be reloaded: {reload}"
                );
            }
        }
        return Err(err);
    }
    Ok(reload_pending)
}

/// The HTTP request may be dropped while the package is checking a write.
/// Restore the files before the caller releases its instance lock.
struct PendingEdit {
    backup: crate::ops::FileBackup,
    pending: bool,
}

impl Drop for PendingEdit {
    fn drop(&mut self) {
        if self.pending
            && let Err(error) = self.backup.rollback()
        {
            tracing::error!("failed to restore cancelled configuration edit: {error}");
        }
    }
}
