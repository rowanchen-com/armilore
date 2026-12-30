//! Application preferences, dashboard pins and installed ordering.
use super::{CatalogService, probe};
use anyhow::Result;
use rusqlite::{Connection, params};
use std::collections::HashSet;

pub(crate) struct DashboardApps {
    pub installed_count: i64,
    pub catalog_count: Option<usize>,
    pub quick_apps: Vec<QuickApp>,
}

#[derive(serde::Serialize)]
pub(crate) struct QuickApp {
    install_id: i64,
    id: String,
    name: String,
    instance_name: String,
    version: String,
    image_tag: Option<String>,
    build_method: Option<String>,
    deployment: String,
    service_status: String,
    web_ui: String,
    port: String,
    has_logo: bool,
}

impl CatalogService {
    pub(crate) fn set_update_ignored(
        &self,
        id: i64,
        current: &str,
        target: &str,
        ignored: bool,
    ) -> Result<bool> {
        let Some(cfg) = self.load_installed_config(id)? else {
            return Ok(false);
        };
        if current != cfg.version || target.is_empty() {
            return Ok(false);
        }
        let package = self.package_for_upgrade(&cfg)?;
        if package.recommended_upgrade(&cfg) != Some(target) {
            return Ok(false);
        }
        self.db.with_conn(|c| {
            let changed = c.execute(
                "UPDATE app_installs SET ignored_update=?1,updated_at=unixepoch()
                 WHERE id=?2 AND package=?3 AND version=?4
                   AND (?5=0 OR COALESCE(json_extract(params_json,'$.tag'),version)=version)
                   AND NOT EXISTS(SELECT 1 FROM tasks WHERE package=?3 AND status='running')",
                params![
                    if ignored { target } else { "" },
                    id,
                    cfg.id,
                    current,
                    package.is_container()
                ],
            )?;
            Ok(changed == 1)
        })
    }

    pub fn set_installed_instance_home(&self, install_id: i64, home: bool) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1)",
                [install_id],
                |r| r.get(0),
            )?;
            anyhow::ensure!(exists, "installed instance not found");
            let mut ids = Self::quick_ids(&tx)?;
            if home && !ids.contains(&install_id) {
                anyhow::ensure!(
                    ids.len() < Self::MAX_DASHBOARD_QUICK_APPS,
                    "dashboard quick apps limit reached"
                );
                ids.push(install_id);
            } else if !home {
                ids.retain(|id| *id != install_id);
            }
            Self::write_quick_ids(&tx, &ids)?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn save_installed_order(&self, items: &[(i64, i64)]) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            for (install_id, pos) in items {
                tx.execute(
                    "UPDATE app_installs SET sort_order = ?2 WHERE id = ?1",
                    params![install_id, pos],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// Maximum number of installed apps that may be pinned to the Dashboard Quick Apps card.
    pub const MAX_DASHBOARD_QUICK_APPS: usize = 6;

    pub(super) fn quick_ids(c: &Connection) -> Result<Vec<i64>> {
        let mut stmt = c.prepare(
            "SELECT id FROM app_installs WHERE home_position IS NOT NULL ORDER BY home_position",
        )?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// The pin and its position belong to the installation. All callers hold a transaction.
    pub(super) fn write_quick_ids(c: &Connection, ids: &[i64]) -> Result<()> {
        anyhow::ensure!(
            ids.len() <= Self::MAX_DASHBOARD_QUICK_APPS,
            "too many quick apps"
        );
        let mut seen = HashSet::new();
        c.execute(
            "UPDATE app_installs SET home_position=NULL WHERE home_position IS NOT NULL",
            [],
        )?;
        let mut pin = c.prepare("UPDATE app_installs SET home_position=?1 WHERE id=?2")?;
        for (index, &id) in ids.iter().enumerate() {
            anyhow::ensure!(seen.insert(id), "duplicate installed instance");
            let changed = pin.execute(params![index as i64 + 1, id])?;
            anyhow::ensure!(changed == 1, "installed instance {id} no longer exists");
        }
        Ok(())
    }

    /// Overview cards never execute a recipe. Read only the pinned snapshots
    /// and cached logos, leaving bundle verification to the management view.
    pub(crate) fn dashboard_apps(&self) -> Result<DashboardApps> {
        let manifests = self
            .load_cached_manifests()
            .inspect_err(|err| {
                tracing::warn!("store unavailable, displaying installed applications: {err}");
            })
            .ok();
        self.db.with_conn(|c| {
            let installed_count =
                c.query_row("SELECT COUNT(*) FROM app_installs", [], |r| r.get(0))?;
            let mut stmt = c.prepare(
                "SELECT package, app_name, name, version, deployment, service_status,
                        last_probed_at, web_ui, CASE WHEN json_valid(params_json)
                        THEN CAST(json_extract(params_json, '$.port') AS TEXT) END,
                        CASE WHEN deployment='container' AND json_valid(params_json)
                        THEN CAST(json_extract(params_json, '$.tag') AS TEXT) END,
                        CASE WHEN deployment='standalone' AND json_valid(params_json)
                        THEN CAST(json_extract(params_json, '$.build') AS TEXT) END
                 FROM app_installs WHERE id=?1",
            )?;
            let ids = Self::quick_ids(c)?;
            let mut quick_apps = Vec::with_capacity(ids.len());
            for install_id in ids {
                let app = stmt.query_row([install_id], |r| {
                    let id: String = r.get(0)?;
                    let manifest = manifests
                        .as_ref()
                        .and_then(|all| all.iter().find(|m| m.raw.id == id));
                    Ok(QuickApp {
                        install_id,
                        id,
                        name: r.get(1)?,
                        instance_name: r.get(2)?,
                        version: r.get(3)?,
                        deployment: r.get(4)?,
                        service_status: probe::visible_status(&r.get::<_, String>(5)?, r.get(6)?),
                        web_ui: r.get(7)?,
                        port: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                        image_tag: r.get(9)?,
                        build_method: r
                            .get::<_, Option<String>>(10)?
                            .filter(|method| matches!(method.as_str(), "source" | "prebuilt")),
                        has_logo: manifest.is_some_and(|m| m.has_logo),
                    })
                })?;
                quick_apps.push(app);
            }
            Ok(DashboardApps {
                installed_count,
                catalog_count: manifests
                    .as_ref()
                    .filter(|m| !m.is_empty())
                    .map(|m| m.len()),
                quick_apps,
            })
        })
    }

    pub fn save_dashboard_quick_apps(&self, install_ids: &[i64]) -> Result<()> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            Self::write_quick_ids(&tx, install_ids)?;
            tx.commit()?;
            Ok(())
        })
    }
}
