//! App catalog: package manifests (`<catalog>/<id>/data.yml`) merged with stored
//! preferences, saved installation configuration, and live task/service state.

pub mod actions;
mod backup;
mod bundles;
mod cache;
mod deployment;
mod instances;
pub(crate) mod manifest;
mod preferences;
pub mod probe;
pub mod runner;
pub mod sync;
mod types;

pub use types::{
    ActionSpec, AppDetail, AppPackage, AppPreference, AppSavedConfig, ContainerAdvancedConfig,
    InstalledAppConfig, InstalledAppInstance, MountSpec, StoreSettings, StoredAppState,
    WorkbenchSpec, WorkbenchTuneField, supports_deep_management,
};
use types::{CachedManifest, ManifestCache, PersistedCatalogIndex, RawManifest};

/// Prevent a Git checkout from replacing files while an application is using them.
pub(crate) fn checkout_lock() -> &'static tokio::sync::RwLock<()> {
    static LOCK: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());
    &LOCK
}

use crate::db::Database;
use anyhow::Result;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

const MANIFEST_STAT_TTL: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct CatalogService {
    catalog_dir: Arc<RwLock<PathBuf>>,
    root_dir: PathBuf,
    db: Database,
    cache: Arc<RwLock<Option<ManifestCache>>>,
}

impl CatalogService {
    pub fn new(catalog_dir: PathBuf, root_dir: PathBuf, db: Database) -> Self {
        Self {
            catalog_dir: Arc::new(RwLock::new(catalog_dir)),
            root_dir,
            db,
            cache: Arc::new(RwLock::new(None)),
        }
    }

    pub fn catalog_dir(&self) -> PathBuf {
        self.catalog_dir
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|e| e.into_inner().clone())
    }

    pub fn set_catalog_dir(&self, path: PathBuf) {
        if let Ok(mut guard) = self.catalog_dir.write() {
            *guard = path;
        }
        self.invalidate_cache();
    }

    /// Clears the in-memory parsed YAML manifest cache (called after store sync or explicit refresh).
    pub fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.write() {
            *guard = None;
        }
    }

    /// Returns the declarative `workbench:` specification declared in `<catalog>/<id>/data.yml`.
    pub fn workbench_spec(&self, id: &str) -> Result<Option<WorkbenchSpec>> {
        self.workbench_for_deployment(id, "", None)
    }

    pub fn workbench_for_deployment(
        &self,
        id: &str,
        deployment: &str,
        install_id: Option<i64>,
    ) -> Result<Option<WorkbenchSpec>> {
        let select = |raw: &RawManifest| -> Option<WorkbenchSpec> {
            if deployment.is_empty() || deployment == raw.deployment {
                return raw.workbench.clone();
            }
            raw.alternatives
                .iter()
                .find(|other| other.deployment == deployment)
                .and_then(|mode| mode.workbench.clone())
        };
        if let Some(iid) = install_id
            && let Some(dir) = self.instance_dir(id, iid)?
        {
            return Ok(select(&Self::checked_manifest(id, &dir)?.raw));
        }
        let entries = self.manifests_for_installs();
        if let Some(entry) = entries.iter().find(|m| m.raw.id == id) {
            return Ok(select(&entry.raw));
        }
        let Some(dir) = self.retained_dir(id)? else {
            return Ok(None);
        };
        Ok(select(&Self::checked_manifest(id, &dir)?.raw))
    }

    /// True if an application declares a `workbench:` spec in the catalog OR has a built-in native fallback.
    #[allow(dead_code)]
    pub fn supports_deep_management(&self, id: &str) -> bool {
        if self.workbench_spec(id).ok().flatten().is_some() {
            return true;
        }
        supports_deep_management(id)
    }

    pub fn logo_path(&self, id: &str) -> Option<PathBuf> {
        if !valid_app_id(id) {
            return None;
        }
        let dir = self.package_dir(id).ok()?;
        for name in ["logo.svg", "logo.png", "icon.svg", "icon.png"] {
            let p = dir.join(name);
            if p.exists() {
                return Some(p);
            }
        }
        None
    }

    /// Reads the package's README (`README.md` or `README_en.md`) and optional container
    /// `docker-compose.yml` template for the selected version.
    pub fn load_app_detail(
        &self,
        id: &str,
        version: Option<&str>,
        locale: &str,
    ) -> Result<Option<AppDetail>> {
        if !valid_app_id(id) {
            return Ok(None);
        }
        let dir = self.package_dir(id)?;
        if !dir.join("data.yml").exists() {
            return Ok(None);
        }

        let readme_candidates = if locale.starts_with("en") {
            ["README_en.md", "README.md"]
        } else {
            ["README.md", "README_en.md"]
        };
        let mut readme = String::new();
        for name in readme_candidates {
            if let Ok(text) = fs::read_to_string(dir.join(name)) {
                readme = text;
                break;
            }
        }

        let versions = read_versions(&dir);
        let selected_ver = version
            .filter(|v| !v.is_empty() && valid_version_segment(v))
            .map(str::to_string)
            .or_else(|| versions.first().cloned())
            .unwrap_or_default();

        let mut docker_compose = String::new();
        let mut default_port = None;
        let mut default_bind = String::new();
        let mut image = String::new();

        if !selected_ver.is_empty() {
            let vdir = dir.join("versions").join(&selected_ver);
            if let Ok(yaml) = fs::read_to_string(vdir.join("docker-compose.yml")) {
                docker_compose = yaml;
            }
            if let Ok(raw) = fs::read_to_string(vdir.join("data.yml"))
                && let Ok(val) = serde_yaml::from_str::<serde_yaml::Value>(&raw)
            {
                default_port = val
                    .get("default_port")
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u16::try_from(n).ok());
                default_bind = val
                    .get("default_bind")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                image = val
                    .get("image")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
            }
        }

        Ok(Some(AppDetail {
            id: id.to_string(),
            version: selected_ver,
            readme,
            docker_compose,
            default_port,
            default_bind,
            image,
        }))
    }

    /// Loads saved installation configuration, parameters, container resource limits, and
    /// active/template Compose YAML for an installed package.
    pub fn load_app_config(&self, id: &str) -> Result<Option<AppSavedConfig>> {
        let Some(iid) = self.instance_id(id, None)? else {
            return Ok(None);
        };
        let Some(instance) = self.load_installed_config(iid)? else {
            return Ok(None);
        };
        Ok(Some(AppSavedConfig {
            id: instance.id,
            name: instance.name,
            instance_name: instance.instance_name,
            kind: instance.kind,
            deployment: instance.deployment,
            version: instance.version,
            service_status: instance.service_status,
            installed_at: instance.installed_at,
            install_dir: instance.install_dir,
            web_ui: instance.web_ui,
            params: instance.params,
            advanced: instance.advanced,
            docker_compose: instance.docker_compose,
            raw_compose: instance.raw_compose,
        }))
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
        self.build_packages(&[manifest], Some(deployment))?
            .pop()
            .ok_or_else(|| anyhow::anyhow!("no usable package for {id}"))
    }

    /// Always select an explicit deployment from the original manifest. The package
    /// shown in the store may already reflect a different installed alternative.
    pub fn package_for_install(&self, id: &str, deployment: Option<&str>) -> Result<AppPackage> {
        anyhow::ensure!(valid_app_id(id), "invalid package id");
        let manifest = Self::checked_manifest(id, &self.catalog_dir().join(id))?;
        let dep = deployment
            .filter(|s| !s.is_empty())
            .unwrap_or(&manifest.raw.deployment)
            .to_owned();
        let mut pkg = self
            .build_packages(&[manifest], Some(&dep))?
            .pop()
            .ok_or_else(|| anyhow::anyhow!("unknown package {id}"))?;
        if !pkg.compatibility.min_panel.is_empty() {
            let installed = crate::config::VERSION;
            anyhow::ensure!(
                compare_version(installed, &pkg.compatibility.min_panel)
                    != std::cmp::Ordering::Less,
                "requires Armilore {}",
                pkg.compatibility.min_panel
            );
        }
        if !pkg.compatibility.max_panel.is_empty() {
            anyhow::ensure!(
                compare_version(crate::config::VERSION, &pkg.compatibility.max_panel)
                    == std::cmp::Ordering::Less,
                "requires Armilore older than {}",
                pkg.compatibility.max_panel
            );
        }
        let arch = match std::env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "amd64",
            v => v,
        };
        let allowed = |list: &[String], value: &str| {
            list.is_empty() || list.iter().any(|s| s.eq_ignore_ascii_case(value))
        };
        anyhow::ensure!(
            allowed(&pkg.compatibility.os, std::env::consts::OS),
            "unsupported OS for {}",
            pkg.id
        );
        anyhow::ensure!(
            allowed(&pkg.compatibility.architectures, arch),
            "unsupported architecture: {arch}"
        );
        if !pkg.compatibility.distributions.is_empty() {
            let profile = crate::distro::detect();
            anyhow::ensure!(
                profile.id != "centos",
                "CentOS is EOL and not supported by Armilore; use Debian 11+, Ubuntu 22.04+, OpenCloudOS 9+, Alibaba Cloud Linux 3+, Rocky 9+, or AlmaLinux 9+"
            );
            anyhow::ensure!(
                allowed(&pkg.compatibility.distributions, &profile.id),
                "unsupported distribution: {}",
                profile.id
            );
        }
        pkg.deployment = dep;
        Ok(pkg)
    }

    /// The overview only needs a count, not full details and saved parameters.
    pub fn package_count(&self) -> Result<usize> {
        Ok(self.load_cached_manifests()?.len())
    }

    pub fn list_packages(&self) -> Result<Vec<AppPackage>> {
        let manifests = self.load_cached_manifests()?;
        self.build_packages(&manifests, None)
    }

    fn build_packages(
        &self,
        manifests: &[CachedManifest],
        selected: Option<&str>,
    ) -> Result<Vec<AppPackage>> {
        if manifests.is_empty() {
            return Ok(Vec::new());
        }
        let prefs = self.load_preferences()?;
        let states = self.load_states()?;
        let running_tasks = self.load_running_tasks()?;
        let mut items = Vec::with_capacity(manifests.len());
        let root_str = self.root_dir.to_string_lossy().replace('\\', "/");

        for entry in manifests.iter() {
            let raw = entry.raw.clone();
            let versions = entry.versions.clone();
            let has_logo = entry.has_logo;
            let pref = prefs
                .get(&raw.id)
                .cloned()
                .unwrap_or_else(|| AppPreference {
                    package: raw.id.clone(),
                    home: false,
                    position: 0,
                    ignored_update: String::new(),
                });

            let stored = states.get(&raw.id).cloned().unwrap_or_default();
            let running_task_id = running_tasks.get(&raw.id).copied();

            let mut active_deployment = raw.deployment;
            let mut active_description = raw.description;
            let mut active_actions = raw.actions;
            let mut active_mounts = raw.mounts;
            let mut active_compat = raw.compatibility;
            let mut active_lifecycle = raw.lifecycle;
            let mut requires = raw.requires;
            let mut conflicts = raw.conflicts;
            let requested = selected.unwrap_or_default();
            if !requested.is_empty()
                && requested != active_deployment
                && let Some(alt) = raw.alternatives.iter().find(|a| a.deployment == requested)
            {
                active_deployment = alt.deployment.clone();
                requires = alt.requires.clone();
                conflicts = alt.conflicts.clone();
                if !alt.description.is_empty() {
                    active_description = alt.description.clone();
                }
                if !alt.actions.is_empty() {
                    active_actions = alt.actions.clone();
                }
                if !alt.mounts.is_empty() {
                    active_mounts = alt.mounts.clone();
                }
                if !alt.compatibility.os.is_empty() {
                    active_compat = alt.compatibility.clone();
                }
                if !alt.lifecycle.verify.is_empty() {
                    active_lifecycle = alt.lifecycle.clone();
                }
            }

            let saved_params: BTreeMap<String, String> =
                serde_json::from_str(&stored.params_json).unwrap_or_default();
            let port = saved_params.get("port").cloned().unwrap_or_default();

            let install_dir = resolve_install_dir(
                &root_str,
                &raw.id,
                &raw.kind,
                &active_deployment,
                &active_mounts,
            );

            let service_status = if stored.installed {
                if stored.service_status.is_empty() {
                    "unknown".to_string()
                } else {
                    stored.service_status.clone()
                }
            } else {
                String::new()
            };

            let display_version = if !versions.is_empty() {
                versions[0].clone()
            } else if !raw.version.is_empty() {
                raw.version
            } else {
                "1.0.0".into()
            };

            let instance_name = if stored.instance_name.is_empty() {
                raw.id.clone()
            } else {
                stored.instance_name.clone()
            };

            if selected.is_some() && !requested.is_empty() && requested != active_deployment {
                anyhow::bail!("deployment {requested} is unavailable for {}", raw.id);
            }
            let installed_count = stored.count;
            let is_installed = stored.installed;
            let deep_manage =
                raw.workbench.is_some() || supports_deep_management(&raw.id);

            items.push(AppPackage {
                id: raw.id,
                name: raw.name,
                version: display_version,
                versions,
                group: if raw.group.is_empty() {
                    "system".into()
                } else {
                    raw.group
                },
                kind: if raw.kind.is_empty() {
                    "native".into()
                } else {
                    raw.kind
                },
                deployment: active_deployment,
                homepage: raw.homepage,
                description: active_description,
                capabilities: raw.capabilities,
                compatibility: active_compat,
                lifecycle: active_lifecycle,
                requires,
                conflicts,
                mounts: active_mounts,
                actions: active_actions,
                alternatives: raw.alternatives,
                installed: is_installed,
                state: if is_installed {
                    "installed".to_string()
                } else {
                    "not_installed".to_string()
                },
                service_status,
                instance_name,
                actual: stored.actual.clone(),
                update: String::new(),
                port,
                web_ui: stored.web_ui,
                install_dir,
                installed_at: stored.installed_at,
                running_task_id,
                installed_count,
                deep_manage,
                has_logo,
                preference: pref,
            });
        }

        items.sort_by(|a, b| {
            let ap = a.preference.position;
            let bp = b.preference.position;
            if ap > 0 && bp > 0 && ap != bp {
                return ap.cmp(&bp);
            }
            if ap > 0 && bp == 0 {
                return std::cmp::Ordering::Less;
            }
            if ap == 0 && bp > 0 {
                return std::cmp::Ordering::Greater;
            }
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        });

        Ok(items)
    }

    pub fn load_store_settings(&self) -> Result<StoreSettings> {
        let raw = self.db.get_setting("app_store_settings")?;
        let mut settings: StoreSettings = raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let dir = self.catalog_dir();
        settings.catalog_path = dir.to_string_lossy().replace('\\', "/");
        if settings.sync_repo_url.trim().is_empty() {
            settings.sync_repo_url =
                sync::detect_git_remote(&dir).unwrap_or_else(|| sync::DEFAULT_REPO_URL.to_string());
        }
        if settings.sync_branch.trim().is_empty() {
            settings.sync_branch = sync::DEFAULT_BRANCH.to_string();
        }
        if settings.last_sync_commit.trim().is_empty()
            && let Some(commit) = sync::detect_git_commit(&dir)
        {
            settings.last_sync_commit = commit;
        }
        if settings.last_sync_status.trim().is_empty() {
            settings.last_sync_status = "idle".to_string();
        }
        Ok(settings)
    }

    pub fn save_store_settings(&self, settings: &StoreSettings) -> Result<()> {
        self.db
            .set_setting("app_store_settings", &serde_json::to_string(settings)?)
    }

    fn load_running_tasks(&self) -> Result<HashMap<String, i64>> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT package, MAX(id) FROM tasks WHERE status = 'running' AND package != '' GROUP BY package",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            let mut map = HashMap::new();
            for row in rows.flatten() {
                map.insert(row.0, row.1);
            }
            Ok(map)
        })
    }

    pub fn release_tag(dir: &Path, version: &str) -> Option<String> {
        if !valid_version_segment(version) {
            return None;
        }
        let path = dir.join("versions").join(version).join("data.yml");
        let raw = fs::read_to_string(path).ok()?;
        let value: serde_yaml::Value = serde_yaml::from_str(&raw).ok()?;
        value.get("release_tag")?.as_str().map(str::to_string)
    }
}

fn compare_version(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let mut left = a.trim_start_matches('v').split('.');
    let mut right = b.trim_start_matches('v').split('.');
    loop {
        let (x, y) = (left.next(), right.next());
        if x.is_none() && y.is_none() {
            return Ordering::Equal;
        }
        let (x, y) = (x.unwrap_or("0"), y.unwrap_or("0"));
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(l), Ok(r)) => l.cmp(&r),
            (Ok(_), Err(_)) => Ordering::Greater,
            (Err(_), Ok(_)) => Ordering::Less,
            _ => x.cmp(y),
        };
        if ord != Ordering::Equal {
            return ord;
        }
    }
}

fn read_versions(app_dir: &Path) -> Vec<String> {
    let mut versions = Vec::new();
    let versions_dir = app_dir.join("versions");
    if versions_dir.exists()
        && let Ok(v_entries) = fs::read_dir(&versions_dir)
    {
        for ve in v_entries.flatten() {
            if ve.file_type().is_ok_and(|t| t.is_dir())
                && let Some(name) = ve.file_name().to_str()
                && valid_version_segment(name)
            {
                versions.push(name.to_string());
            }
        }
    }
    versions.sort_by(|a, b| compare_version(b, a).then_with(|| b.cmp(a)));
    versions
}

fn resolve_install_dir(
    root: &str,
    id: &str,
    kind: &str,
    deployment: &str,
    mounts: &[MountSpec],
) -> String {
    let trimmed = root.trim_end_matches('/');
    if kind == "container" || deployment == "container" {
        return format!("{trimmed}/docker/apps/{id}");
    }
    if deployment == "standalone" {
        return format!("{trimmed}/server/{id}");
    }
    if let Some(first) = mounts.first()
        && !first.host.is_empty()
    {
        return first.host.replace("${ARMILORE_ROOT}", trimmed);
    }
    format!("{trimmed}/server/{id}")
}

fn valid_app_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn valid_version_segment(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 64
        && !v.contains("..")
        && v.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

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
        let catalog_dir = dir.path().join("apps");
        let redis_dir = catalog_dir.join("redis");
        fs::create_dir_all(redis_dir.join("versions/7.4")).unwrap();
        fs::write(
            redis_dir.join("data.yml"),
            "id: redis\nname: Redis\nversion: '7.4'\ngroup: database\nkind: native\ndeployment: system\ndescription:\n  zh-CN: 内存缓存\n",
        )
        .unwrap();

        let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let svc = CatalogService::new(catalog_dir.clone(), dir.path().to_path_buf(), db);

        // First read populates cache.
        let pkgs = svc.list_packages().unwrap();
        assert_eq!(pkgs.len(), 1);
        assert_eq!(pkgs[0].id, "redis");

        // Record an installed instance (captures offline snapshot).
        let (install_id, _) = svc
            .upsert_installed_instance(
                "redis",
                "redis-main",
                "system",
                "7.4",
                &BTreeMap::new(),
                &ContainerAdvancedConfig::default(),
                "",
                false,
                None,
            )
            .unwrap();

        // Wipe the entire catalog directory and invalidate cache -> simulates offline/broken store.
        fs::remove_dir_all(&catalog_dir).unwrap();
        svc.invalidate_cache();
        assert!(svc.list_packages().unwrap().is_empty());

        // Installed instance MUST still appear and be readable from SQLite snapshot!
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
        let catalog_dir = dir.path().join("apps");
        let caddy_dir = catalog_dir.join("caddy");
        fs::create_dir_all(&caddy_dir).unwrap();
        fs::write(
            caddy_dir.join("data.yml"),
            "id: caddy\nname: Caddy\nversion: '2.9'\ngroup: web\nkind: native\ndeployment: system\n",
        )
        .unwrap();

        let db = Database::open(&dir.path().join("test.sqlite")).unwrap();
        let svc1 = CatalogService::new(catalog_dir.clone(), dir.path().to_path_buf(), db.clone());
        assert_eq!(svc1.list_packages().unwrap().len(), 1);
        assert!(db.get_setting("catalog_index_cache").unwrap().is_some());

        // Simulate fresh process start (empty L1 RAM cache): L2 SQLite index loads immediately.
        let svc2 = CatalogService::new(catalog_dir, dir.path().to_path_buf(), db);
        let pkgs = svc2.list_packages().unwrap();
        assert_eq!(pkgs.len(), 1);
        assert_eq!(pkgs[0].id, "caddy");
    }
}
