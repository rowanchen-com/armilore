//! App catalog data structures shared across manifest decoding, L1/L2 caching,
//! multi-instance projections, and HTTP handlers.

use super::sync;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppPreference {
    pub package: String,
    pub home: bool,
    pub position: i64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ignored_update: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MountSpec {
    #[serde(default)]
    pub host: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub container: String,
    #[serde(default)]
    pub description: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CompatibilitySpec {
    #[serde(default)]
    pub min_panel: String,
    #[serde(default)]
    pub max_panel: String,
    #[serde(default)]
    pub os: Vec<String>,
    #[serde(default)]
    pub architectures: Vec<String>,
    #[serde(default)]
    pub distributions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LifecycleSpec {
    #[serde(default)]
    pub verify: String,
    #[serde(default)]
    pub rollback: String,
    /// Empty means the package handles compatibility itself.
    #[serde(default)]
    pub upgrade_scope: String,
}

impl LifecycleSpec {
    pub(crate) fn permits_upgrade(&self, current: &str, target: &str) -> bool {
        let depth = match self.upgrade_scope.as_str() {
            "" => return true,
            "major" => 1,
            "series" => 2,
            _ => return false,
        };
        let numeric = |version: &str| {
            version.split('.').count() >= depth
                && version
                    .split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        };
        numeric(current)
            && numeric(target)
            && current
                .split('.')
                .take(depth)
                .eq(target.split('.').take(depth))
            && !super::compare_version(current, target).is_gt()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AlternativeSpec {
    #[serde(default)]
    pub requires: Vec<String>,
    #[serde(default)]
    pub conflicts: Vec<String>,
    #[serde(default)]
    pub workbench: Option<WorkbenchSpec>,
    #[serde(default)]
    pub deployment: String,
    #[serde(default)]
    pub description: HashMap<String, String>,
    #[serde(default)]
    pub compatibility: CompatibilitySpec,
    #[serde(default)]
    pub lifecycle: LifecycleSpec,
    #[serde(default)]
    pub mounts: Vec<MountSpec>,
    #[serde(default)]
    pub actions: Vec<ActionSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionSpec {
    pub id: String,
    #[serde(default)]
    pub destructive: bool,
    #[serde(default)]
    pub label: HashMap<String, String>,
    #[serde(default)]
    pub resource: String,
    #[serde(default)]
    pub fields: Vec<ActionField>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ActionField {
    pub key: String,
    #[serde(default)]
    pub label: HashMap<String, String>,
    #[serde(default)]
    pub hint: HashMap<String, String>,
    #[serde(rename = "type", default = "default_field_type")]
    pub kind: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub display: HashMap<String, HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<String>,
    #[serde(default)]
    pub version_default: bool,
}

fn default_field_type() -> String {
    "text".to_string()
}

fn default_restart_policy() -> String {
    "unless-stopped".to_string()
}

fn default_memory_unit() -> String {
    "M".to_string()
}

fn default_true() -> bool {
    true
}

/// 1Panel-compatible container deployment options applied to Docker Compose apps.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContainerAdvancedConfig {
    #[serde(default)]
    pub container_name: String,
    #[serde(default)]
    pub allow_port: bool,
    #[serde(default)]
    pub specify_ip: String,
    #[serde(default = "default_restart_policy")]
    pub restart_policy: String,
    #[serde(default)]
    pub cpu_quota: f64,
    #[serde(default)]
    pub memory_limit: f64,
    #[serde(default = "default_memory_unit")]
    pub memory_unit: String,
    #[serde(default = "default_true")]
    pub pull_image: bool,
    #[serde(default)]
    pub edit_compose: bool,
}

impl Default for ContainerAdvancedConfig {
    fn default() -> Self {
        Self {
            container_name: String::new(),
            allow_port: false,
            specify_ip: String::new(),
            restart_policy: default_restart_policy(),
            cpu_quota: 0.0,
            memory_limit: 0.0,
            memory_unit: default_memory_unit(),
            pull_image: true,
            edit_compose: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WorkbenchTuneField {
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub section: String,
    #[serde(default)]
    pub directive: String,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub hint: String,
    #[serde(default)]
    pub default_value: String,
    #[serde(default)]
    pub target: String,
}

pub fn supports_deep_management(app_id: &str) -> bool {
    matches!(
        app_id,
        "nginx" | "php" | "mysql" | "mariadb" | "postgresql" | "redis"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WorkbenchSpec {
    #[serde(default)]
    pub service_units: Vec<String>,
    #[serde(default)]
    pub process_names: Vec<String>,
    #[serde(default)]
    pub config_path: String,
    #[serde(default)]
    pub config_fallbacks: Vec<String>,
    #[serde(default)]
    pub secondary_config_path: String,
    #[serde(default)]
    pub secondary_config_fallbacks: Vec<String>,
    #[serde(default)]
    pub secondary_label: String,
    #[serde(default)]
    pub log_path: String,
    #[serde(default)]
    pub log_fallbacks: Vec<String>,
    #[serde(default)]
    pub tune_fields: Vec<WorkbenchTuneField>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct RawManifest {
    #[serde(default)]
    pub(super) schema_version: u32,
    pub(super) id: String,
    pub(super) name: String,
    #[serde(default)]
    pub(super) version: String,
    #[serde(default)]
    pub(super) group: String,
    #[serde(default)]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) deployment: String,
    #[serde(default)]
    pub(super) homepage: String,
    #[serde(default)]
    pub(super) description: HashMap<String, String>,
    #[serde(default)]
    pub(super) capabilities: Vec<String>,
    #[serde(default)]
    pub(super) compatibility: CompatibilitySpec,
    #[serde(default)]
    pub(super) lifecycle: LifecycleSpec,
    #[serde(default)]
    pub(super) requires: Vec<String>,
    #[serde(default)]
    pub(super) conflicts: Vec<String>,
    #[serde(default)]
    pub(super) mounts: Vec<MountSpec>,
    #[serde(default)]
    pub(super) actions: Vec<ActionSpec>,
    #[serde(default)]
    pub(super) alternatives: Vec<AlternativeSpec>,
    #[serde(default)]
    pub(super) workbench: Option<WorkbenchSpec>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppPackage {
    pub id: String,
    pub name: String,
    pub version: String,
    pub versions: Vec<String>,
    pub group: String,
    pub kind: String,
    pub deployment: String,
    pub homepage: String,
    pub description: HashMap<String, String>,
    pub capabilities: Vec<String>,
    pub compatibility: CompatibilitySpec,
    pub lifecycle: LifecycleSpec,
    pub requires: Vec<String>,
    pub conflicts: Vec<String>,
    pub mounts: Vec<MountSpec>,
    pub actions: Vec<ActionSpec>,
    pub alternatives: Vec<AlternativeSpec>,
    pub installed: bool,
    pub state: String,
    pub service_status: String,
    pub instance_name: String,
    pub actual: String,
    pub update: String,
    pub port: String,
    pub web_ui: String,
    pub install_dir: String,
    pub installed_at: i64,
    pub running_task_id: Option<i64>,
    pub installed_count: usize,
    pub deep_manage: bool,
    pub has_logo: bool,
    pub preference: AppPreference,
}

/// One installed application instance stored in `app_installs` (supports multi-instance
/// Docker Compose apps and multi-version native runtimes like PHP 8.3 + PHP 8.4).
#[derive(Debug, Clone, Serialize)]
pub struct InstalledAppInstance {
    pub build_method: Option<String>,
    pub build_profile: Option<String>,
    pub capabilities: Vec<String>,
    pub adopted: bool,
    pub service_unit: String,
    pub install_id: i64,
    pub package: String,
    pub name: String,
    pub app_name: String,
    pub group: String,
    pub kind: String,
    pub deployment: String,
    pub version: String,
    pub latest_version: String,
    pub versions: Vec<String>,
    pub description: HashMap<String, String>,
    pub service_status: String,
    pub port: String,
    pub web_ui: String,
    pub install_dir: String,
    pub home: bool,
    pub sort_order: i64,
    pub installed_at: i64,
    pub running_task_id: Option<i64>,
    pub has_logo: bool,
    pub deep_manage: bool,
    pub catalog_missing: bool,
    pub last_probed_at: i64,
    pub runner_available: bool,
    pub can_operate: bool,
    pub mounts: Vec<MountSpec>,
    pub actions: Vec<ActionSpec>,
}

/// Saved per-instance configuration returned to the Params & Compose Diff drawer.
#[derive(Debug, Clone, Serialize)]
pub struct InstalledAppConfig {
    pub install_id: i64,
    pub id: String,
    pub name: String,
    pub instance_name: String,
    pub kind: String,
    pub deployment: String,
    pub version: String,
    pub service_status: String,
    pub installed_at: i64,
    pub install_dir: String,
    pub web_ui: String,
    pub params: BTreeMap<String, String>,
    pub advanced: ContainerAdvancedConfig,
    pub docker_compose: String,
    pub raw_compose: String,
}

fn default_sync_branch() -> String {
    sync::DEFAULT_BRANCH.to_string()
}

fn default_auto_sync_interval_hours() -> u32 {
    6
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoreSettings {
    #[serde(default)]
    pub install_allow_port: bool,
    #[serde(default = "default_true")]
    pub upgrade_backup: bool,
    #[serde(default)]
    pub upgrade_delete_image: bool,
    #[serde(default)]
    pub uninstall_delete_backup: bool,
    #[serde(default)]
    pub uninstall_delete_image: bool,
    #[serde(default)]
    pub sync_repo_url: String,
    #[serde(default = "default_sync_branch")]
    pub sync_branch: String,
    #[serde(default = "default_auto_sync_interval_hours")]
    pub auto_sync_interval_hours: u32,
    #[serde(default)]
    pub last_sync_at: i64,
    #[serde(default)]
    pub last_sync_success_at: i64,
    #[serde(default)]
    pub last_sync_status: String,
    #[serde(default)]
    pub last_sync_commit: String,
    #[serde(default)]
    pub last_sync_message: String,
    #[serde(default)]
    pub last_sync_trigger: String,
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default)]
    pub next_auto_sync_at: i64,
    #[serde(default)]
    pub catalog_path: String,
}

impl Default for StoreSettings {
    fn default() -> Self {
        Self {
            install_allow_port: false,
            upgrade_backup: true,
            upgrade_delete_image: false,
            uninstall_delete_backup: false,
            uninstall_delete_image: false,
            sync_repo_url: String::new(),
            sync_branch: default_sync_branch(),
            auto_sync_interval_hours: default_auto_sync_interval_hours(),
            last_sync_at: 0,
            last_sync_success_at: 0,
            last_sync_status: "idle".to_string(),
            last_sync_commit: String::new(),
            last_sync_message: String::new(),
            last_sync_trigger: String::new(),
            consecutive_failures: 0,
            next_auto_sync_at: 0,
            catalog_path: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AppDetail {
    pub id: String,
    pub version: String,
    pub readme: String,
    pub docker_compose: String,
    pub default_port: Option<u16>,
    pub default_bind: String,
    pub image: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppSavedConfig {
    pub id: String,
    pub name: String,
    pub instance_name: String,
    pub kind: String,
    pub deployment: String,
    pub version: String,
    pub service_status: String,
    pub installed_at: i64,
    pub install_dir: String,
    pub web_ui: String,
    pub params: BTreeMap<String, String>,
    pub advanced: ContainerAdvancedConfig,
    pub docker_compose: String,
    pub raw_compose: String,
}

#[derive(Debug, Clone, Default)]
pub struct StoredAppState {
    pub installed: bool,
    pub count: usize,
    pub actual: String,
    pub instance_name: String,
    pub params_json: String,
    pub web_ui: String,
    pub service_status: String,
    pub installed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CachedManifest {
    pub(super) raw: RawManifest,
    pub(super) versions: Vec<String>,
    pub(super) has_logo: bool,
    pub(super) has_runner: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct PersistedCatalogIndex {
    pub(super) dir: String,
    pub(super) fingerprint: String,
    pub(super) entries: Vec<CachedManifest>,
}

#[derive(Debug, Clone)]
pub(super) struct ManifestCache {
    pub(super) dir: PathBuf,
    pub(super) fingerprint: String,
    pub(super) checked_at: Instant,
    pub(super) entries: Arc<Vec<CachedManifest>>,
}
