//! Project installed Compose web servers into the website renderer.
//! Never infer the configuration dialect from an application name or category.
use super::deployment::container;
use super::{ConfigCheck, RawManifest, valid_app_id, valid_release_version, workbench};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use std::path::PathBuf;

pub(crate) fn is_server(capabilities: &[String]) -> bool {
    capabilities
        .iter()
        .any(|c| matches!(c.as_str(), "web.nginx" | "web.openresty"))
}

/// Validate the explicit web server capability before comparing its contract
/// with a management update. A package name, tuning form, or file name never
/// grants website-provider behavior by itself.
pub(super) fn validate_capabilities(raw: &RawManifest) -> Result<()> {
    if !is_server(&raw.capabilities) {
        return Ok(());
    }
    let wb = raw
        .workbench
        .as_ref()
        .context("missing web container workbench")?;
    ensure!(
        raw.deployment == "container"
            && wb.config_check == Some(ConfigCheck::TestReload)
            && wb.config_path
                == "${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/conf/nginx.conf"
            && wb
                .log_path
                .starts_with("${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/logs/"),
        "web servers require test-reload and instance-local configuration and logs"
    );
    Ok(())
}

pub(crate) struct Provider {
    pub id: i64,
    pub package: String,
    pub name: String,
    pub version: String,
    pub config: PathBuf,
    pub logs: PathBuf,
    pub container_name: String,
    pub instance_name: String,
    pub capabilities: Vec<String>,
}

struct Installed {
    id: i64,
    package: String,
    version: String,
    instance: String,
    advanced: String,
}

impl Installed {
    fn resolve(&self, state: &AppState) -> Result<Option<Provider>> {
        let package = &self.package;
        ensure!(
            valid_app_id(package) && package != "shared",
            "invalid web server package"
        );
        let key = state.catalog.management_key(package, self.id)?;
        let manifest = state.catalog.archived_metadata(package, &key)?;
        let raw = &manifest.raw;
        if !is_server(&raw.capabilities) {
            return Ok(None);
        }
        ensure!(
            raw.deployment == "container" && crate::docker::project_name(&self.instance),
            "invalid web container"
        );
        let wb = raw
            .workbench
            .as_ref()
            .context("missing web server workbench")?;
        ensure!(
            self.version.is_empty() || valid_release_version(&self.version),
            "invalid server version"
        );
        let (config, _, log) = workbench::resolve_paths(state, &self.instance, &self.version, wb)?;
        let logs = log
            .parent()
            .context("missing web log directory")?
            .to_owned();
        let container_name =
            container::name(&self.instance, &serde_json::from_str(&self.advanced)?);
        ensure!(
            crate::docker::valid_name(&container_name),
            "invalid web container"
        );
        Ok(Some(Provider {
            id: self.id,
            package: package.clone(),
            name: raw.name.clone(),
            version: self.version.clone(),
            config,
            logs,
            container_name,
            instance_name: self.instance.clone(),
            capabilities: raw.capabilities.clone(),
        }))
    }
}

pub(crate) fn providers(
    state: &AppState,
    package: Option<&str>,
    install: Option<i64>,
) -> Result<Vec<Provider>> {
    // Release SQLite before opening retained manifests, which use the same connection.
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, package, version, name, advanced_json FROM app_installs
             WHERE deployment='container' AND (?1 IS NULL OR package=?1) AND (?2 IS NULL OR id=?2)
             ORDER BY id",
        )?;
        let rows = stmt.query_map(rusqlite::params![package, install], |row| {
            Ok(Installed {
                id: row.get(0)?,
                package: row.get(1)?,
                version: row.get(2)?,
                instance: row.get(3)?,
                advanced: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut result = Vec::new();
    for row in rows {
        match row.resolve(state) {
            Ok(Some(provider)) => result.push(provider),
            Ok(None) => {}
            Err(error) if package.is_some() => return Err(error),
            Err(error) => tracing::debug!("ignoring unavailable manifest {}: {error}", row.package),
        }
    }
    Ok(result)
}
