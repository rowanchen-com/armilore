//! App catalog: package manifests (`<catalog>/<id>/data.yml`) merged with stored
//! preferences, saved installation configuration, and live task/service state.

pub mod actions;
mod bundles;
mod cache;
pub(crate) mod capabilities;
mod compatibility;
pub(crate) mod deployment;
mod detail;
pub(crate) use deployment::{project_backup, rebuild, rollback};
pub(crate) mod fastcgi;
pub(crate) mod instances;
mod manifest;
mod preferences;
pub mod probe;
mod releases;
pub mod runner;
mod runtime_options;
pub mod sync;
mod types;
mod versions;
pub(crate) mod web;
pub(crate) mod workbench;

use crate::db::Database;
use anyhow::Result;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
pub use types::{
    ActionSpec, AppPackage, ConfigCheck, ContainerAdvancedConfig, InstalledAppConfig,
    InstalledAppInstance, StoreSettings, WorkbenchSpec, WorkbenchTuneField,
};
use types::{CachedManifest, ManifestCache, PersistedCatalogIndex, RawManifest, StoredAppState};
pub(crate) use versions::{compare_version, valid_app_id, valid_release_version};
use versions::{read_versions, resolve_install_dir};

/// Web UI links appear in the read-only inventory and dashboard. Never
/// publish embedded credentials, including values saved by older clients.
pub(crate) fn valid_web_ui(value: &str) -> bool {
    value.is_empty()
        || (value.len() <= 2048
            && (value.starts_with("https://") || value.starts_with("http://"))
            && !value
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
            && url::Url::parse(value).is_ok_and(|url| {
                url.has_host() && url.username().is_empty() && url.password().is_none()
            }))
}

fn public_web_ui(value: String) -> String {
    if valid_web_ui(&value) {
        value
    } else {
        String::new()
    }
}
pub(crate) type CheckoutRead = tokio::sync::RwLockReadGuard<'static, u64>;

/// A writer advances the revision when the live checkout may change. This
/// lets queued actions release the read lock until their app lock is ready.
pub(crate) fn checkout_lock() -> &'static tokio::sync::RwLock<u64> {
    static LOCK: tokio::sync::RwLock<u64> = tokio::sync::RwLock::const_new(0);
    &LOCK
}

/// Keep filesystem work off the async worker. The blocking job retains the
/// checkout lock even if the HTTP or MCP request is cancelled.
pub(crate) async fn read_checkout<T: Send + 'static>(
    read: impl FnOnce() -> T + Send + 'static,
) -> Result<T> {
    let guard = checkout_lock().read().await;
    Ok(tokio::task::spawn_blocking(move || {
        let _guard = guard;
        read()
    })
    .await?)
}

#[derive(Clone)]
pub struct CatalogService {
    catalog_dir: PathBuf,
    root_dir: PathBuf,
    db: Database,
    cache: Arc<RwLock<Option<ManifestCache>>>,
    archives: Arc<RwLock<cache::ArchiveIndex>>,
}

const LOGO_FILES: [&str; 2] = ["logo.svg", "logo.png"];

fn find_logo(dir: &std::path::Path) -> Option<PathBuf> {
    use std::os::unix::fs::OpenOptionsExt;
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return None;
    }
    LOGO_FILES
        .into_iter()
        .map(|name| dir.join(name))
        .find(|path| {
            path.symlink_metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
                && std::fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(path)
                    .is_ok()
        })
}

impl CachedManifest {
    fn fastcgi_socket(&self) -> &str {
        self.raw
            .workbench
            .as_ref()
            .map_or("", |w| w.fastcgi_socket.as_str())
    }
}

impl CatalogService {
    pub fn new(layout: &crate::config::Layout, db: Database) -> Self {
        Self {
            catalog_dir: layout.appstore_dir().join("apps"),
            root_dir: layout.root.clone(),
            db,
            cache: Arc::new(RwLock::new(None)),
            archives: Default::default(),
        }
    }

    pub fn catalog_dir(&self) -> &std::path::Path {
        &self.catalog_dir
    }

    /// Clears the in-memory parsed YAML manifest cache (called after store sync or explicit refresh).
    pub fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.write() {
            *guard = None;
        }
        if let Ok(mut archives) = self.archives.write() {
            archives.clear();
        }
    }

    pub fn logo_path(&self, id: &str) -> Option<PathBuf> {
        if !valid_app_id(id) {
            return None;
        }
        if let Some(logo) = find_logo(&self.catalog_dir().join(id)) {
            return Some(logo);
        }
        // The newest instance may lack a logo or its bundle may be unavailable.
        // Release the database connection before verifying any archives.
        let digests = self
            .db
            .with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT bundle_digest FROM app_installs WHERE package=?1
                     GROUP BY bundle_digest ORDER BY MAX(id) DESC",
                )?;
                let rows = stmt.query_map([id], |row| row.get::<_, String>(0))?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .ok()?;
        digests.iter().find_map(|digest| {
            let dir = self.verified_dir(id, digest).ok()?;
            find_logo(&dir)
        })
    }

    fn manifests_for_installs(&self) -> Arc<Vec<CachedManifest>> {
        self.load_cached_manifests().unwrap_or_else(|err| {
            tracing::warn!("store unavailable, using installed metadata: {err}");
            Arc::new(Vec::new())
        })
    }

    pub fn installed_package(
        &self,
        id: &str,
        deployment: &str,
        install_id: i64,
    ) -> Result<AppPackage> {
        let dir = self.management_dir(id, install_id)?;
        let manifest = Self::checked_manifest(id, &dir)?;
        anyhow::ensure!(
            manifest.raw.deployment == deployment,
            "installed deployment does not match the recipe"
        );
        self.build_packages(&[manifest])?
            .pop()
            .ok_or_else(|| anyhow::anyhow!("no usable package for {id}"))
    }

    pub fn package_for_install(&self, id: &str) -> Result<AppPackage> {
        self.release_package(id)
    }

    /// Upgrades always use the current catalog recipe for the installed deployment.
    pub(crate) fn package_for_upgrade(&self, cfg: &InstalledAppConfig) -> Result<AppPackage> {
        let pkg = self.release_package(&cfg.id)?;
        anyhow::ensure!(
            pkg.deployment == cfg.deployment,
            "upgrade changes the installed deployment"
        );
        anyhow::ensure!(
            pkg.fastcgi_socket == cfg.fastcgi_socket,
            "upgrade changes the installed FastCGI socket path"
        );
        Ok(pkg)
    }

    fn release_package(&self, id: &str) -> Result<AppPackage> {
        anyhow::ensure!(valid_app_id(id), "invalid package id");
        let manifest = Self::checked_manifest(id, &self.catalog_dir().join(id))?;
        let pkg = self
            .build_packages(&[manifest])?
            .pop()
            .ok_or_else(|| anyhow::anyhow!("unknown package {id}"))?;
        pkg.check_compatibility()?;
        Ok(pkg)
    }

    pub fn list_packages(&self) -> Result<Vec<AppPackage>> {
        let manifests = self.load_cached_manifests()?;
        self.build_packages(&manifests)
    }

    pub(crate) fn catalog_count(&self) -> Result<Option<usize>> {
        let manifests = self.load_cached_manifests()?;
        Ok((!manifests.is_empty()).then_some(manifests.len()))
    }

    fn build_packages(&self, manifests: &[CachedManifest]) -> Result<Vec<AppPackage>> {
        if manifests.is_empty() {
            return Ok(Vec::new());
        }
        let mut states = self.load_states()?;
        let running_tasks = self.load_running_tasks()?;
        let host = crate::host::distro::detect();
        let mut items = Vec::with_capacity(manifests.len());
        let root_str = self.root_dir.to_string_lossy().replace('\\', "/");

        for entry in manifests.iter() {
            let raw = &entry.raw;
            let versions = entry.versions.clone();
            let has_logo = entry.has_logo && find_logo(&self.catalog_dir().join(&raw.id)).is_some();

            let stored = states.remove(&raw.id).unwrap_or_default();
            let running_task_id = running_tasks.get(&raw.id).copied();

            let deep_manage = raw.workbench.is_some();
            let install_dir = resolve_install_dir(&root_str, &raw.id);
            let instance_name = if stored.instance_name.is_empty() {
                raw.id.clone()
            } else {
                stored.instance_name
            };
            let installed_count = stored.count;
            let is_installed = installed_count > 0;
            items.push(AppPackage {
                extensions: raw.workbench.as_ref().and_then(|w| w.extensions.clone()),
                unavailable: raw.compatibility.unavailable(&host),
                fastcgi_socket: entry.fastcgi_socket().to_owned(),
                id: raw.id.clone(),
                name: raw.name.clone(),
                version: raw.version.clone(),
                versions,
                group: raw.group.clone(),
                kind: raw.kind.clone(),
                deployment: raw.deployment.to_owned(),
                homepage: raw.homepage.clone(),
                description: raw.description.clone(),
                capabilities: raw.capabilities.clone(),
                inventory: raw.inventory.clone(),
                compatibility: raw.compatibility.clone(),
                lifecycle: raw.lifecycle.clone(),
                requires: raw.requires.to_vec(),
                conflicts: raw.conflicts.to_vec(),
                mounts: raw.mounts.to_vec(),
                actions: actions::resolved_actions(&raw.actions, &root_str),
                installed: is_installed,
                state: if is_installed {
                    "installed".to_string()
                } else {
                    "not_installed".to_string()
                },
                service_status: stored.service_status,
                instance_name,
                actual: stored.actual,
                port: stored.port,
                web_ui: public_web_ui(stored.web_ui),
                install_dir,
                installed_at: stored.installed_at,
                running_task_id,
                installed_count,
                deep_manage,
                has_logo,
            });
        }

        items.sort_by_cached_key(|item| item.name.to_lowercase());

        Ok(items)
    }

    fn load_running_tasks(&self) -> Result<HashMap<String, i64>> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT package, MAX(id) FROM tasks WHERE status = 'running' AND package != '' GROUP BY package",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            let mut map = HashMap::new();
            for row in rows {
                let row = row?;
                map.insert(row.0, row.1);
            }
            Ok(map)
        })
    }
}

#[cfg(test)]
pub(crate) fn fixture_release(app: &std::path::Path, version: &str) {
    let dir = app.join("versions").join(version);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("data.yml"),
        format!(
            "version: '{version}'
image: 'fixture:{version}'
files: [docker-compose.yml]
"
        ),
    )
    .unwrap();
    std::fs::write(
        dir.join("docker-compose.yml"),
        "services:
  app:
    image: fixture:${APP_IMAGE_TAG}
    container_name: ${ARMILORE_CONTAINER_NAME}
",
    )
    .unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::Path;

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn installed_instance_survives_offline_catalog_and_cache_invalidates() {
        let dir = TempTestDir::new("catalog");
        let layout = crate::config::Layout::new(dir.path());
        let catalog_dir = layout.appstore_dir().join("apps");
        let redis_dir = catalog_dir.join("redis");
        crate::catalog::fixture_release(&redis_dir, "7.4");
        fs::write(redis_dir.join("run.sh"), "#!/bin/sh\n").unwrap();
        fs::write(
            redis_dir.join("data.yml"),
            "schema_version: 1\ncompatibility: { min_panel: '0.0.1', architectures: [amd64, arm64] }\nlifecycle: {verify: installed}\nactions: [{id: install}]\nid: redis\nname: Redis\nversion: '7.4'\ngroup: database\nkind: container\ndeployment: container\ncapabilities: [container]\ndescription:\n  zh-CN: 内存缓存\n",
        )
        .unwrap();

        let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let svc = CatalogService::new(&layout, db);

        // First read populates cache.
        let pkgs = svc.list_packages().unwrap();
        assert_eq!(pkgs.len(), 1);
        assert_eq!(pkgs[0].id, "redis");

        let (_, digest) = svc.capture_bundle("redis").unwrap();
        let (install_id, _) = svc
            .insert_installed_instance(
                &pkgs[0],
                "7.4",
                &runner::Installation {
                    instance_name: "redis-main".into(),
                    params: BTreeMap::new(),
                    advanced: ContainerAdvancedConfig::default(),
                    compose_yaml: String::new(),
                    pin_home: false,
                },
                &digest,
                "unknown",
            )
            .unwrap();

        // Wipe the entire catalog directory and invalidate cache -> simulates offline/broken store.
        fs::remove_dir_all(&catalog_dir).unwrap();
        svc.invalidate_cache();
        assert!(svc.list_packages().unwrap().is_empty());

        // The installed actions still come from the retained bundle.
        let installed = svc.list_installed_instances().unwrap();
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].install_id, install_id);
        assert_eq!(installed[0].app_name, "Redis");
        assert_eq!(installed[0].group, "database");
        assert!(installed[0].catalog_missing);

        let cfg = svc.load_installed_config(install_id).unwrap().unwrap();
        assert_eq!(cfg.id, "redis");
        assert_eq!(cfg.name, "Redis");
    }

    #[test]
    fn l2_sqlite_catalog_cache_persists_across_service_restart() {
        let dir = TempTestDir::new("catalog-l2");
        let layout = crate::config::Layout::new(dir.path());
        let catalog_dir = layout.appstore_dir().join("apps");
        let caddy_dir = catalog_dir.join("caddy");
        crate::catalog::fixture_release(&caddy_dir, "2.9");
        fs::write(caddy_dir.join("run.sh"), "#!/bin/sh\n").unwrap();
        fs::write(
            caddy_dir.join("data.yml"),
            "schema_version: 1\ncompatibility: { min_panel: '0.0.1', architectures: [amd64, arm64] }\nlifecycle: {verify: installed}\nactions: [{id: install}]\nid: caddy\nname: Caddy\nversion: '2.9'\ngroup: web\nkind: container\ndeployment: container\ncapabilities: [container]\n",
        )
        .unwrap();

        let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let svc1 = CatalogService::new(&layout, db.clone());
        assert_eq!(svc1.list_packages().unwrap().len(), 1);
        assert!(db.get_setting("catalog_index_cache").unwrap().is_some());

        // Simulate fresh process start (empty L1 RAM cache): L2 SQLite index loads immediately.
        let svc2 = CatalogService::new(&layout, db);
        let pkgs = svc2.list_packages().unwrap();
        assert_eq!(pkgs.len(), 1);
        assert_eq!(pkgs[0].id, "caddy");
    }
}
