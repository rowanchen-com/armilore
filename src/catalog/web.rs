//! Project only compatible, installed native recipes into the website renderer.
//! Never infer the configuration dialect from an application name or category.
use super::{ConfigCheck, RawManifest, valid_app_id, valid_release_version, workbench};
use crate::{host::systemd::valid_unit, state::AppState};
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
        .context("web server capability requires a standalone workbench")?;
    let prefix = format!("${{ARMILORE_ROOT}}/server/{}/", raw.id);
    let local = |path: &str| {
        path.strip_prefix(&prefix).is_some_and(|tail| {
            !tail.contains(['\0', '\n', '\r', '\\'])
                && tail.split('/').all(|p| !matches!(p, "" | "." | ".."))
                && !tail.replace("${VERSION}", "1").contains('$')
        })
    };
    ensure!(
        raw.deployment == "standalone"
            && matches!(wb.service_units.as_slice(), [unit] if valid_unit(&unit.replace("${VERSION}", "1")))
            && wb.config_check == Some(ConfigCheck::TestReload)
            && local(&wb.config_path)
            && wb.config_path[prefix.len()..].contains('/')
            && local(&wb.log_path),
        "web server capability requires one service unit, test-reload and package-local config and log paths"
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
    pub unit: Option<String>,
}

struct Installed {
    id: i64,
    package: String,
    version: String,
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
        ensure!(raw.deployment == "standalone", "wrong server deployment");
        let wb = raw
            .workbench
            .as_ref()
            .context("missing web server workbench")?;
        ensure!(
            self.version.is_empty() || valid_release_version(&self.version),
            "invalid server version"
        );
        let (config, _, log) = workbench::resolve_paths(state, &self.version, wb);
        let base = state.layout.server_dir.join(package);
        let logs = log
            .parent()
            .context("missing web log directory")?
            .to_owned();
        for path in [&config, &logs] {
            ensure!(
                path.starts_with(&base)
                    && !path
                        .components()
                        .any(|c| c == std::path::Component::ParentDir),
                "web server path outside the installation"
            );
        }
        let unit = match wb.service_units.as_slice() {
            [unit] if !self.version.is_empty() || !unit.contains("${VERSION}") => {
                Some(unit.replace("${VERSION}", &self.version)).filter(|s| valid_unit(s))
            }
            _ => None,
        };
        Ok(Some(Provider {
            id: self.id,
            package: package.clone(),
            name: raw.name.clone(),
            version: self.version.clone(),
            config,
            logs,
            unit,
        }))
    }
}

pub(crate) fn providers(state: &AppState, package: Option<&str>) -> Result<Vec<Provider>> {
    // Release SQLite before opening retained manifests, which use the same connection.
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, package, version FROM app_installs
             WHERE deployment='standalone' AND (?1 IS NULL OR package=?1)
             ORDER BY id",
        )?;
        let rows = stmt.query_map([package], |row| {
            Ok(Installed {
                id: row.get(0)?,
                package: row.get(1)?,
                version: row.get(2)?,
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
            Err(error) => tracing::debug!("ignoring unavailable recipe {}: {error}", row.package),
        }
    }
    Ok(result)
}
