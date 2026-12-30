//! Resolve configuration and log paths for one installed deployment.

use crate::catalog::WorkbenchSpec;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};

fn expand_template_path(raw: &str, root_str: &str, version: &str) -> PathBuf {
    let trimmed_root = root_str.trim_end_matches('/');
    PathBuf::from(
        raw.replace("${ARMILORE_ROOT}", trimmed_root)
            .replace("${VERSION}", version),
    )
}

/// A management update may expose an existing file under the primary config
/// directory. It cannot relocate a service or redirect an existing editor.
pub(in crate::catalog) fn compatible_layout(
    root: &Path,
    version: &str,
    original: Option<&WorkbenchSpec>,
    candidate: Option<&WorkbenchSpec>,
) -> Result<bool> {
    let (Some(old), Some(new)) = (original, candidate) else {
        return Ok(original.is_none() && candidate.is_none());
    };
    if old.service_units != new.service_units
        || old.config_path != new.config_path
        || old.log_path != new.log_path
    {
        return Ok(false);
    }
    if old.secondary_config_path == new.secondary_config_path {
        return Ok(true);
    }
    if !old.secondary_config_path.is_empty() || old.config_path.is_empty() {
        return Ok(false);
    }
    let root = clean_path(root);
    let main = expand_template_path(&old.config_path, &root, version).canonicalize()?;
    let secondary = expand_template_path(&new.secondary_config_path, &root, version);
    if !secondary.symlink_metadata()?.is_file() {
        return Ok(false);
    }
    let secondary = secondary.canonicalize()?;
    Ok(main != secondary
        && main
            .parent()
            .is_some_and(|base| secondary.starts_with(base)))
}

/// Paths come exclusively from the active deployment's manifest.
pub(in crate::catalog) fn resolve_paths(
    state: &AppState,
    version: &str,
    wb: &WorkbenchSpec,
) -> (PathBuf, Option<PathBuf>, PathBuf) {
    let root = state.layout.root.to_string_lossy().replace('\\', "/");
    let resolve = |primary: &str| expand_template_path(primary, &root, version);
    let secondary =
        (!wb.secondary_config_path.is_empty()).then(|| resolve(&wb.secondary_config_path));
    (resolve(&wb.config_path), secondary, resolve(&wb.log_path))
}

/// An operation always uses one instance and the verified bundle that supplied its paths.
pub(super) struct Target {
    pub id: i64,
    pub spec: WorkbenchSpec,
    pub archive: PathBuf,
    pub name: String,
    pub version: String,
}

pub(super) fn resolve(state: &AppState, app_id: &str, id: i64) -> Result<Option<Target>> {
    let (name, version): (String, String) = state.db.with_conn(|db| {
        db.query_row(
            "SELECT name, version FROM app_installs WHERE id=?1 AND package=?2 AND deployment='standalone'",
            rusqlite::params![id, app_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .context("installation changed, reopen the workbench")
    })?;
    let archive = state.catalog.management_dir(app_id, id)?;
    let Some(spec) = state.catalog.recipe_workbench(app_id, &archive)? else {
        return Ok(None);
    };
    ensure!(
        !spec.config_path.is_empty(),
        "missing workbench configuration path"
    );
    let requires_version = [
        &spec.config_path,
        &spec.secondary_config_path,
        &spec.log_path,
    ]
    .into_iter()
    .any(|path| path.contains("${VERSION}"));
    if requires_version {
        ensure!(
            crate::catalog::valid_release_version(&version),
            "invalid or missing installed version"
        );
    }
    Ok(Some(Target {
        id,
        spec,
        archive,
        name,
        version,
    }))
}

impl Target {
    pub fn paths(&self, state: &AppState) -> (PathBuf, Option<PathBuf>, PathBuf) {
        resolve_paths(state, &self.version, &self.spec)
    }
}

pub(in crate::catalog) fn log_path(
    state: &AppState,
    package: &str,
    version: &str,
    install_id: i64,
) -> Result<PathBuf> {
    let selected = resolve(state, package, install_id)?.context("no file log available")?;
    ensure!(selected.version == version, "instance version changed");
    ensure!(!selected.spec.log_path.is_empty(), "no file log available");
    Ok(selected.paths(state).2)
}

/// Files included in a requested pre-upgrade configuration snapshot.
pub(in crate::catalog) fn configuration_files(
    state: &AppState,
    id: i64,
    package: &str,
    version: &str,
) -> Result<Vec<PathBuf>> {
    let Some(selected) = resolve(state, package, id)? else {
        return Ok(Vec::new());
    };
    ensure!(selected.version == version, "instance version changed");
    let (primary, secondary, _) = selected.paths(state);
    let overrides = super::overrides::paths(&primary, secondary.as_deref(), &selected.spec)?;
    Ok(std::iter::once(primary)
        .chain(secondary)
        .chain(overrides.into_iter().map(|(path, _)| path))
        .collect())
}

pub(super) fn clean_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
