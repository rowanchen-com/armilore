//! Resolve configuration and log paths for one installed deployment.

use crate::catalog::{CatalogService, WorkbenchSpec, instances::snapshots};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};

/// Only accept paths under the declared instance's configuration and log mounts.
/// Check every existing component, including nested configuration directories.
pub(in crate::catalog) fn resolve_paths(
    state: &AppState,
    instance: &str,
    version: &str,
    wb: &WorkbenchSpec,
) -> Result<(PathBuf, Option<PathBuf>, PathBuf)> {
    const PREFIX: &str = "${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/";
    let base = snapshots::instance_dir(state, instance)?;
    let resolve = |raw: &str, mount: &str| -> Result<PathBuf> {
        let relative = raw.strip_prefix(PREFIX).context("invalid workbench path")?;
        ensure!(relative.starts_with(mount), "unexpected workbench mount");
        if relative.contains("${VERSION}") {
            ensure!(
                crate::catalog::valid_release_version(version),
                "invalid installed version"
            );
        }
        let mut path = base.clone();
        for part in relative.replace("${VERSION}", version).split('/') {
            ensure!(
                !part.is_empty()
                    && !part.starts_with('.')
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
                "invalid workbench path component"
            );
            path.push(part);
            ensure!(
                !path.is_symlink(),
                "symlink in workbench path: {}",
                path.display()
            );
        }
        Ok(path)
    };
    let primary = resolve(&wb.config_path, "conf/")?;
    let secondary = (!wb.secondary_config_path.is_empty())
        .then(|| resolve(&wb.secondary_config_path, "conf/"))
        .transpose()?;
    let log = if wb.log_path.is_empty() {
        PathBuf::new()
    } else {
        resolve(&wb.log_path, "logs/")?
    };
    Ok((primary, secondary, log))
}

/// An operation always uses one instance and the verified bundle that supplied its paths.
pub(super) struct Target {
    pub capabilities: Vec<String>,
    pub id: i64,
    pub spec: WorkbenchSpec,
    pub archive: PathBuf,
    pub name: String,
    pub container_name: String,
    pub version: String,
}

pub(super) fn resolve(state: &AppState, app_id: &str, id: i64) -> Result<Option<Target>> {
    let (name, version, advanced): (String, String, String) = state.db.with_conn(|db| {
        db.query_row(
            "SELECT name, version, advanced_json FROM app_installs WHERE id=?1 AND package=?2 AND deployment='container'",
            rusqlite::params![id, app_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .context("installation changed, reopen the workbench")
    })?;
    ensure!(
        crate::docker::project_name(&name),
        "invalid Compose instance"
    );
    let container_name =
        crate::catalog::deployment::container::name(&name, &serde_json::from_str(&advanced)?);
    ensure!(
        crate::docker::valid_name(&container_name),
        "invalid Compose container"
    );
    let archive = state.catalog.management_dir(app_id, id)?;
    let raw = CatalogService::checked_manifest(app_id, &archive)?.raw;
    let Some(mut spec) = raw.workbench else {
        return Ok(None);
    };
    ensure!(
        !spec.config_path.is_empty(),
        "missing workbench configuration path"
    );
    if raw.capabilities.iter().any(|c| c == "web.modules") {
        let (config, _, _) = resolve_paths(state, &name, &version, &spec)?;
        let modules = config.with_file_name("modules-enabled");
        let active = !modules.is_symlink()
            && snapshots::read_file(&modules.join("armilore.conf"), 65536).is_ok_and(|content| {
                String::from_utf8_lossy(&content).lines().any(|line| {
                    line.starts_with("load_module ")
                        && line.ends_with("/ngx_http_brotli_filter_module.so;")
                })
            });
        if !active {
            spec.tune_fields
                .retain(|f| f.key != "brotli" && !f.key.starts_with("brotli_"));
        }
    }
    Ok(Some(Target {
        capabilities: raw.capabilities,
        id,
        spec,
        archive,
        container_name,
        name,
        version,
    }))
}

impl Target {
    pub fn paths(&self, state: &AppState) -> Result<(PathBuf, Option<PathBuf>, PathBuf)> {
        resolve_paths(state, &self.name, &self.version, &self.spec)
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
    Ok(selected.paths(state)?.2)
}

pub(super) fn clean_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
