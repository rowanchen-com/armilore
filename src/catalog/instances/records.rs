//! Persist instance changes and project package summaries from the installed records.
use crate::catalog::{
    AppPackage, CatalogService, StoredAppState, probe, resolve_install_dir, runner::Installation,
};
use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use std::collections::HashMap;

impl CatalogService {
    pub(in crate::catalog) fn insert_installed_instance(
        &self,
        recipe: &AppPackage,
        version: &str,
        install: &Installation,
        bundle: &str,
        status: &str,
    ) -> Result<(i64, bool)> {
        let now = jiff::Timestamp::now().as_second();
        let package = recipe.id.as_str();
        let deployment = recipe.deployment.as_str();
        let params_json = serde_json::to_string(&install.params)?;
        let advanced_json = serde_json::to_string(&install.advanced)?;
        let inst_name = if install.instance_name.is_empty() {
            package
        } else {
            install.instance_name.as_str()
        };

        // Persist the recipe that ran. A newer checkout must not relocate an
        // existing website or change the recorded instance's capabilities.
        let root = self.root_dir.to_string_lossy().replace('\\', "/");
        let dir = resolve_install_dir(
            &root,
            package,
            deployment,
            inst_name,
            crate::catalog::version_subdirectory(&recipe.actions, version),
        );

        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO app_installs (
                    package, name, deployment, version, params_json, advanced_json,
                    compose_yaml, web_ui, service_status, sort_order, installed_at, updated_at,
                    app_name, app_group, app_kind, install_dir, fastcgi_socket, bundle_digest, last_probed_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '', ?15, 0, ?8, ?8,
                         ?9, ?10, ?11, ?12, ?13, ?14, ?8)",
                params![
                    package,
                    inst_name,
                    deployment,
                    version,
                    params_json,
                    advanced_json,
                    install.compose_yaml,
                    now,
                    recipe.name,
                    recipe.group,
                    recipe.kind,
                    dir,
                    recipe.fastcgi_socket,
                    bundle,
                    status,
                ],
            )?;
            let id = tx.last_insert_rowid();
            let mut pinned = false;
            // A full dashboard must not fail a successful installation or displace a user's pin.
            if install.pin_home {
                let mut quick = Self::quick_ids(&tx)?;
                if quick.len() < Self::MAX_DASHBOARD_QUICK_APPS {
                    quick.push(id);
                    Self::write_quick_ids(&tx, &quick)?;
                    pinned = true;
                }
            }
            tx.commit()?;
            Ok((id, pinned))
        })
    }

    pub fn update_installed_instance_web_ui(&self, install_id: i64, web_ui: &str) -> Result<bool> {
        let now = jiff::Timestamp::now().as_second();
        self.db.with_conn(|c| {
            let changed = c.execute(
                "UPDATE app_installs SET web_ui = ?2, updated_at = ?3 WHERE id = ?1",
                params![install_id, web_ui, now],
            )?;
            Ok(changed == 1)
        })
    }

    pub fn delete_installed_instance(&self, install_id: i64) -> Result<Option<String>> {
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let package: Option<String> = tx
                .query_row(
                    "DELETE FROM app_installs WHERE id=?1 RETURNING package",
                    [install_id],
                    |row| row.get(0),
                )
                .optional()?;
            if package.is_some() {
                tx.execute(
                    "DELETE FROM settings WHERE key='previous_config:'||?1",
                    [install_id],
                )?;
            }
            tx.commit()?;
            Ok(package)
        })
    }

    /// Package summaries are projections of installed instances. No separate package-level writes.
    pub(in crate::catalog) fn load_states(&self) -> Result<HashMap<String, StoredAppState>> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT package, version, name, web_ui, service_status, installed_at, last_probed_at,
                        CASE WHEN json_valid(params_json) THEN CAST(json_extract(params_json, '$.port') AS TEXT) END,
                        CASE WHEN deployment='container' AND json_valid(params_json)
                             THEN CAST(json_extract(params_json, '$.tag') AS TEXT) END
                   FROM app_installs ORDER BY package, id",
            )?;
            let mut rows = stmt.query([])?;
            let mut map = HashMap::<String, StoredAppState>::new();
            while let Some(row) = rows.next()? {
                let entry = map.entry(row.get(0)?).or_default();
                let status = probe::visible_status(&row.get::<_, String>(4)?, row.get(6)?);
                let version = match row.get::<_, Option<String>>(8)? {
                    Some(tag) if !tag.is_empty() => tag,
                    _ => row.get(1)?,
                };
                entry.count += 1;
                if entry.count == 1 {
                    entry.actual = version;
                    entry.instance_name = row.get(2)?;
                    entry.web_ui = row.get(3)?;
                    entry.service_status = status;
                    entry.installed_at = row.get(5)?;
                    entry.port = row.get::<_, Option<String>>(7)?.unwrap_or_default();
                } else {
                    if entry.service_status != status {
                        entry.service_status = "mixed".into();
                    }
                    if entry.actual != version {
                        entry.actual.clear();
                    }
                    entry.instance_name.clear();
                    entry.port.clear();
                    entry.web_ui.clear();
                }
            }
            Ok(map)
        })
    }
}
