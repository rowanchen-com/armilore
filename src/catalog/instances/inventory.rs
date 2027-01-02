//! Build the installed inventory from one consistent read. Catalog files are
//! consulted only after releasing the database connection.
mod ports;
pub(super) use ports::instance_directory;

use crate::catalog::{
    CachedManifest, CatalogService, ContainerAdvancedConfig, InstalledAppInstance,
    deployment::container, probe, resolve_install_dir,
};
use crate::host::distro::DistroProfile;
use anyhow::Result;
use rusqlite::Row;
use std::collections::{BTreeMap, HashMap};

/// Keep private parameters and saved metadata out of the serialized view.
pub(super) struct Record {
    pub(super) view: InstalledAppInstance,
    pub(super) params: BTreeMap<String, String>,
    bundle: String,
    compose: String,
    pub(super) fastcgi_socket: String,
    pub(super) ignored_update: String,
    pub(super) edit_compose: bool,
}

impl Record {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let column = row.as_ref().column_index("params_json")?;
        let params_raw: String = row.get(column)?;
        let params: BTreeMap<String, String> =
            serde_json::from_str(&params_raw).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    column,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
        let last_probed_at = row.get("last_probed_at")?;
        let status = row.get::<_, String>("service_status")?;
        let service_status = probe::visible_status(&status, last_probed_at);
        let name: String = row.get("name")?;
        let advanced: ContainerAdvancedConfig =
            serde_json::from_str(&row.get::<_, String>("advanced_json")?).unwrap_or_default();
        let view = InstalledAppInstance {
            fpm_port: params
                .get("fpm_port")
                .and_then(|v| v.parse().ok())
                .filter(|p| *p != 0),
            remark: params.get("remark").unwrap_or(&advanced.remark).clone(),
            ports: advanced.extra_ports.iter().map(|p| p.host).collect(),
            install_id: row.get("id")?,
            package: row.get("package")?,
            container_name: container::name(&name, &advanced),
            name,
            deployment: row.get("deployment")?,
            version: row.get("version")?,
            web_ui: crate::catalog::public_web_ui(row.get("web_ui")?),
            home: row.get("home")?,
            sort_order: row.get("sort_order")?,
            installed_at: row.get("installed_at")?,
            app_name: row.get("app_name")?,
            group: row.get("app_group")?,
            kind: row.get("app_kind")?,
            install_dir: row.get("install_dir")?,
            running_task_id: row.get("task_id")?,
            port: params
                .get("port")
                .or_else(|| params.get("http_port"))
                .cloned()
                .unwrap_or_default(),
            service_status,
            last_probed_at,
            ..Default::default()
        };
        Ok(Self {
            view,
            params,
            bundle: row.get("bundle")?,
            fastcgi_socket: row.get("fastcgi_socket")?,
            ignored_update: row.get("ignored_update")?,
            edit_compose: advanced.edit_compose,
            compose: row.get("compose_yaml")?,
        })
    }

    fn installed(
        &mut self,
        entry: &CachedManifest,
        live: Option<&CachedManifest>,
        host: &DistroProfile,
        root: &str,
    ) {
        let item = &mut self.view;
        let raw = &entry.raw;
        item.app_name.clone_from(&raw.name);
        item.kind.clone_from(&raw.kind);
        item.group.clone_from(&raw.group);
        item.description = raw.description.clone();
        item.unavailable = raw.compatibility.unavailable(host);
        item.runner_available = true;
        item.capabilities.clone_from(&raw.capabilities);
        if crate::catalog::fastcgi::valid_socket(&self.fastcgi_socket) {
            item.fastcgi_socket = Some(
                self.fastcgi_socket
                    .replace("${ARMILORE_ROOT}", root)
                    .replace("${ARMILORE_INSTANCE_NAME}", &item.name),
            );
        }
        item.mounts = raw.mounts.to_vec();
        item.actions = crate::catalog::actions::resolved_actions(&raw.actions, root);
        item.actions.retain(|a| {
            a.id != "rebuild"
                || (item.unavailable.is_none()
                    && raw.capabilities.iter().any(|c| c == "container.rebuild"))
        });
        item.deep_manage = raw.workbench.is_some();
        if let Some(inventory) = raw.inventory.as_ref() {
            item.sql_backup_engine = inventory.sql_import.then(|| inventory.diagnostics.clone());
            item.sql_copy_engine = inventory.sql_copy.then(|| inventory.diagnostics.clone());
        }
        item.install_dir = resolve_install_dir(root, &item.name);
        self.resolve_updates(entry, live, host);
    }

    fn finish(mut self, root: &std::path::Path) -> InstalledAppInstance {
        let item = &mut self.view;
        // The mount shown by the instance drawer must point to the deployed
        // document root, including a custom root inherited by a FastCGI pool.
        let sites = if crate::catalog::web::is_server(&item.capabilities) {
            self.params.get("site_dir").cloned()
        } else if item.fastcgi_socket.is_some() {
            ports::instance_directory(root, &item.name)
                .and_then(|dir| super::snapshots::read_file(&dir.join(".env"), 256 * 1024).ok())
                .and_then(|data| String::from_utf8(data).ok())
                .and_then(|env| {
                    env.lines().find_map(|line| {
                        line.strip_prefix("ARMILORE_SITES_DIR=")
                            .map(|path| path.trim_matches(['\'', '"']).to_owned())
                    })
                })
        } else {
            None
        };
        if let Some(path) = sites.filter(|value| value.starts_with('/')) {
            for mount in &mut item.mounts {
                if mount.host == "${ARMILORE_ROOT}/sites" && mount.container == mount.host {
                    mount.host.clone_from(&path);
                    mount.container.clone_from(&path);
                }
            }
        }
        let published = ports::published(root, item, &self.params, &self.compose);
        item.ports.extend(published);
        item.ports.sort_unstable();
        item.ports.dedup();
        item.https_port = self
            .params
            .get("https_port")
            .and_then(|v| v.parse().ok())
            .filter(|p| *p != 0);
        item.image_tag = self.params.remove("tag");
        if item.version.is_empty() {
            item.actions.retain(|a| !a.needs_installed_version());
        }
        self.view
    }
}

impl CatalogService {
    fn inventory(&self) -> Result<Vec<Record>> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "WITH active AS (
                     SELECT package,target,MAX(id) AS task_id FROM tasks
                     WHERE status='running' AND package<>'' GROUP BY package,target
                 )
                 SELECT i.id,i.package,i.name,i.deployment,i.version,i.params_json,i.web_ui,
                        i.service_status,i.home_position IS NOT NULL AS home,i.sort_order,i.installed_at,i.app_name,i.app_group,
                        i.app_kind,i.install_dir,
                        i.last_probed_at,i.fastcgi_socket,active.task_id,i.ignored_update,
                        i.advanced_json,i.compose_yaml,
                        i.bundle_digest AS bundle
                 FROM app_installs i
                 LEFT JOIN active ON active.package=i.package AND active.target=i.name
                 WHERE i.deployment='container'
                 ORDER BY CASE WHEN i.sort_order>0 THEN 0 ELSE 1 END,i.sort_order,i.id",
            )?;
            let rows = stmt.query_map([], Record::read)?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
    }

    pub fn list_installed_instances(&self) -> Result<Vec<InstalledAppInstance>> {
        let manifests = self.manifests_for_installs();
        let manifest_map: HashMap<&str, &CachedManifest> =
            manifests.iter().map(|m| (m.raw.id.as_str(), m)).collect();
        let rows = self.inventory()?;
        let host = crate::host::distro::detect();
        let root = self.root_dir.to_string_lossy().replace('\\', "/");
        let mut list = Vec::with_capacity(rows.len());
        let mut logos = HashMap::new();
        for mut row in rows {
            let id = row.view.package.as_str();
            row.view.has_logo = *logos
                .entry(id.to_owned())
                .or_insert_with(|| self.logo_path(id).is_some());
            let live = manifest_map.get(id).copied();
            row.view.catalog_missing = live.is_none();
            // Keep the instance visible even if its installation bundle is missing.
            // Do not substitute scripts from a different checkout.
            match self.archived_metadata(id, &row.bundle) {
                Ok(entry) if entry.raw.deployment == row.view.deployment => {
                    row.installed(&entry, live, &host, &root);
                }
                Ok(_) => tracing::warn!(
                    "bundle deployment mismatch for instance {}",
                    row.view.install_id
                ),
                Err(err) => tracing::warn!(
                    "installation bundle unavailable for instance {}: {err:#}",
                    row.view.install_id
                ),
            }
            list.push(row.finish(&self.root_dir));
        }
        Ok(list)
    }
}
