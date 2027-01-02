//! App catalog data structures shared across manifest decoding, L1/L2 caching,
//! multi-instance projections, and HTTP handlers.

use super::{compatibility::Unavailable, sync};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Instant;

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
#[serde(deny_unknown_fields)]
pub struct CompatibilitySpec {
    pub min_panel: String,
    #[serde(default)]
    pub max_panel: String,
    pub architectures: Vec<String>,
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
        super::valid_release_version(current)
            && super::valid_release_version(target)
            && current
                .split('.')
                .take(depth)
                .eq(target.split('.').take(depth))
            && !super::compare_version(current, target).is_gt()
    }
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
#[serde(deny_unknown_fields)]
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
    #[serde(default)]
    pub advanced: bool,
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
    /// Passed to the recipe at install, preserved on later Compose rebuilds.
    #[serde(default)]
    pub install_only: bool,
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
    pub cpu_shares: u32,
    #[serde(default)]
    pub blkio_weight: u16,
    #[serde(default)]
    pub remark: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_ports: Vec<RuntimePort>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mounts: Vec<RuntimeMount>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub environment: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub extra_hosts: String,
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
            cpu_shares: 0,
            blkio_weight: 0,
            remark: String::new(),
            extra_ports: vec![],
            mounts: vec![],
            environment: String::new(),
            extra_hosts: String::new(),
            memory_limit: 0.0,
            memory_unit: default_memory_unit(),
            pull_image: true,
            edit_compose: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimePort {
    pub host: u16,
    pub target: u16,
    pub protocol: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimeMount {
    pub source: String,
    pub target: String,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingFormat {
    Directive,
    Terminated,
    Ini,
    SectionIni,
    Quoted,
    Yaml,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkbenchTuneField {
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub section: String,
    #[serde(default)]
    pub directive: String,
    pub format: SettingFormat,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub hint: String,
    #[serde(default)]
    pub default_value: String,
    #[serde(default)]
    pub target: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConfigCheck {
    Test,
    TestReload,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TuneOverride {
    pub path: String,
    #[serde(default)]
    pub section: String,
    pub fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct WorkbenchSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extensions: Option<ExtensionCatalog>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tune_overrides: Vec<TuneOverride>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub fastcgi_socket: String,
    #[serde(default)]
    pub config_check: Option<ConfigCheck>,
    #[serde(default)]
    pub tuning: String,
    #[serde(default)]
    pub config_path: String,
    #[serde(default)]
    pub secondary_config_path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub global_config_path: String,
    #[serde(default)]
    pub secondary_label: String,
    #[serde(default)]
    pub log_path: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub slow_log_path: String,
    #[serde(default)]
    pub tune_fields: Vec<WorkbenchTuneField>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExtensionCatalog {
    pub core: Vec<String>,
    pub optional: Vec<OptionalExtension>,
    pub presets: Vec<ExtensionPreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OptionalExtension {
    pub name: String,
    pub category: String,
    pub pie: Option<String>,
    pub supported_versions: Vec<String>,
    pub description: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExtensionPreset {
    pub id: String,
    pub label: HashMap<String, String>,
    pub extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawManifest {
    pub(super) schema_version: u32,
    pub(super) id: String,
    pub(super) name: String,
    pub(super) version: String,
    pub(super) group: String,
    pub(super) kind: String,
    pub(super) deployment: String,
    #[serde(default)]
    pub(super) homepage: String,
    #[serde(default)]
    pub(super) description: HashMap<String, String>,
    #[serde(default)]
    pub(super) capabilities: Vec<String>,
    #[serde(default)]
    pub(super) inventory: Option<SqlInventory>,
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
    pub(super) workbench: Option<WorkbenchSpec>,
}

/// Ordered fields correspond to the tab-separated output of the recipe.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InventoryColumn {
    pub key: String,
    #[serde(default)]
    pub label: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SqlInventory {
    pub client: String,
    #[serde(default)]
    pub diagnostics: String,
    #[serde(default)]
    pub sql_import: bool,
    #[serde(default)]
    pub sql_copy: bool,
    pub columns: Vec<InventoryColumn>,
    pub account_columns: Vec<InventoryColumn>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppPackage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extensions: Option<ExtensionCatalog>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) unavailable: Option<Unavailable>,
    #[serde(skip)]
    pub(crate) fastcgi_socket: String,
    #[serde(skip)]
    pub(crate) inventory: Option<SqlInventory>,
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
    pub installed: bool,
    pub state: String,
    pub service_status: String,
    pub instance_name: String,
    pub actual: String,
    pub port: String,
    pub web_ui: String,
    pub install_dir: String,
    pub installed_at: i64,
    pub running_task_id: Option<i64>,
    pub installed_count: usize,
    pub deep_manage: bool,
    pub has_logo: bool,
}

impl AppPackage {
    pub(crate) fn check_compatibility(&self) -> anyhow::Result<()> {
        match self.unavailable {
            Some(Unavailable::Host) => anyhow::bail!("unsupported host for {}", self.id),
            Some(Unavailable::Platform) => {
                anyhow::bail!("no package for this platform: {}", self.id)
            }
            Some(Unavailable::Panel) => {
                anyhow::bail!("incompatible Armilore version for {}", self.id)
            }
            None => Ok(()),
        }
    }

    pub(crate) fn recommended_upgrade(&self, cfg: &InstalledAppConfig) -> Option<&str> {
        if !self.fastcgi_socket.is_empty()
            || cfg.params.get("tag").is_some_and(|tag| tag != &cfg.version)
        {
            return None;
        }
        super::versions::recommended_release(
            &cfg.version,
            &self.version,
            &self.actions,
            &self.versions,
            &self.lifecycle,
        )
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AvailableUpdate {
    pub current: String,
    pub version: String,
    pub ignored: bool,
    pub batch: bool,
}

/// One installed Compose project, identified independently of its package and version.
#[derive(Debug, Default, Clone, Serialize)]
pub struct InstalledAppInstance {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fpm_port: Option<u16>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub remark: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fastcgi_socket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) unavailable: Option<Unavailable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sql_copy_engine: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sql_backup_engine: Option<String>,
    pub supports_upgrade_backup: bool,
    pub upgrade_scope: String,
    pub image_tag: Option<String>,
    pub capabilities: Vec<String>,
    pub install_id: i64,
    pub package: String,
    pub name: String,
    pub app_name: String,
    pub group: String,
    pub kind: String,
    pub deployment: String,
    pub version: String,
    pub latest_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<AvailableUpdate>,
    pub versions: Vec<String>,
    pub description: HashMap<String, String>,
    pub service_status: String,
    pub port: String,
    pub ports: Vec<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub https_port: Option<u16>,
    pub container_name: String,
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
    pub image: String,
    pub custom_layer: bool,
    #[serde(skip)]
    pub(crate) fastcgi_socket: String,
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
    pub last_sync_mode: String,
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
            last_sync_mode: String::new(),
            consecutive_failures: 0,
            next_auto_sync_at: 0,
            catalog_path: String::new(),
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct StoredAppState {
    pub count: usize,
    pub actual: String,
    pub instance_name: String,
    pub port: String,
    pub web_ui: String,
    pub service_status: String,
    pub installed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CachedManifest {
    pub(super) raw: RawManifest,
    pub(super) versions: Vec<String>,
    pub(super) has_logo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct PersistedCatalogIndex {
    pub(super) fingerprint: String,
    pub(super) entries: Vec<CachedManifest>,
}

#[derive(Debug, Clone)]
pub(super) struct ManifestCache {
    pub(super) fingerprint: String,
    pub(super) checked_at: Instant,
    pub(super) entries: Arc<Vec<CachedManifest>>,
}
