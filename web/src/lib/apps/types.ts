import type { DistroProfile } from '@/lib/distro';

/** Wire types shared by the catalog, installed instances and workbench. */
export type LocalizedText = Record<string, string>;

type AppActionFieldType = 'text' | 'password' | 'select' | 'multiselect';

export interface ExtensionPreset {
  id: string;
  label: LocalizedText;
  extensions: string[];
}

export interface UserExtensionPreset {
  id: number;
  name: string;
  extensions: string[];
}

export interface ExtensionCatalog {
  core: string[];
  optional: {
    name: string;
    category: string;
    pie: string | null;
    supported_versions: string[];
    description: LocalizedText;
  }[];
  presets: ExtensionPreset[];
}

export type ExtensionOrigin = 'builtin' | 'core' | 'official' | 'third_party' | 'pie';

export interface RuntimeExtension {
  name: string;
  module: string;
  category: string;
  kind: 'core' | 'prebuilt' | 'pie';
  origin?: ExtensionOrigin;
  installed: boolean;
  removable: boolean;
  supported: boolean;
  pie: string | null;
}

export interface ExtensionInventory {
  core: string[];
  presets?: ExtensionPreset[];
  loaded?: string[];
  builtin?: string[];
  extensions: RuntimeExtension[];
}

export interface WebModule {
  name: string;
  build_mode: string;
  status: 'ready' | 'pending' | 'failed';
  enabled: boolean;
  files: string[];
  description: LocalizedText;
}

export interface HttpsGuard {
  anti_hijack: boolean;
  reject_default_handshake: boolean;
  custom_port_redirect: boolean;
}

export interface ConnectionMetrics {
  active: number;
  accepts: number;
  handled: number;
  requests: number;
  reading: number;
  writing: number;
  waiting: number;
}

export interface AppActionField {
  key: string;
  label?: LocalizedText;
  hint?: LocalizedText;
  type: AppActionFieldType;
  required: boolean;
  advanced?: boolean;
  default?: string;
  options?: string[];
  display?: Record<string, LocalizedText>;
  pattern?: string;
  choices?: 'catalog/versions';
  install_only?: boolean;
}

export interface AppAction {
  id: string;
  destructive: boolean;
  label: LocalizedText;
  resource?: string;
  fields?: AppActionField[];
}

interface AppMount {
  host: string;
  container?: string;
  description?: LocalizedText;
}

interface AppCompatibility {
  min_panel: string;
  architectures: string[];
  platforms?: Array<{ id: string; series: string; min_version?: string; arch?: string }>;
  max_panel: string;
}

interface AppLifecycle {
  verify: string;
  rollback: string;
  upgrade_scope?: '' | 'major' | 'series';
}

export interface ContainerAdvancedConfig {
  extra_ports?: { host: number; target: number; protocol: 'tcp' | 'udp' }[];
  environment?: string;
  mounts?: { source: string; target: string; read_only: boolean }[];
  extra_hosts?: string;
  container_name: string;
  remark: string;
  allow_port: boolean;
  specify_ip: string;
  restart_policy: 'always' | 'unless-stopped' | 'on-failure' | 'no';
  cpu_quota: number;
  cpu_shares: number;
  blkio_weight: number;
  memory_limit: number;
  memory_unit: 'M' | 'G';
  pull_image: boolean;
  edit_compose: boolean;
}

export interface AppPackage {
  extensions?: ExtensionCatalog;
  unavailable?: 'host' | 'platform' | 'panel';
  id: string;
  name: string;
  version: string;
  versions: string[];
  group: string;
  kind: 'container';
  deployment: 'container';
  homepage: string;
  description: LocalizedText;
  capabilities: string[];
  compatibility?: AppCompatibility;
  lifecycle?: AppLifecycle;
  requires?: string[];
  conflicts?: string[];
  mounts?: AppMount[];
  actions: AppAction[];
  installed: boolean;
  installed_count: number;
  deep_manage: boolean;
  state: string;
  service_status: string;
  instance_name: string;
  actual?: string;
  port?: string;
  web_ui?: string;
  install_dir?: string;
  installed_at?: number;
  running_task_id?: number | null;
  has_logo: boolean;
}

export interface InstalledAppInstance {
  fpm_port?: number;
  remark?: string;
  container_name: string;
  ports: number[];
  https_port?: number;
  upgrade_scope: '' | 'major' | 'series';
  fastcgi_socket?: string;
  unavailable?: AppPackage['unavailable'];
  sql_copy_engine?: 'mysql' | 'postgres';
  sql_backup_engine?: 'mysql' | 'postgres';
  supports_upgrade_backup: boolean;
  image_tag?: string | null;
  capabilities: string[];
  install_id: number;
  package: string;
  name: string;
  app_name: string;
  group: string;
  kind: 'container';
  deployment: 'container';
  version: string;
  latest_version: string;
  update?: { current: string; version: string; ignored: boolean; batch: boolean };
  versions: string[];
  description: LocalizedText;
  service_status: string;
  port: string;
  web_ui: string;
  install_dir: string;
  home: boolean;
  sort_order: number;
  installed_at: number;
  running_task_id?: number | null;
  has_logo: boolean;
  deep_manage: boolean;
  catalog_missing: boolean;
  runner_available: boolean;
  can_operate?: boolean;
  last_probed_at?: number;
  mounts: AppMount[];
  actions: AppAction[];
}

export interface AppSavedConfig {
  image?: string;
  custom_layer?: boolean;
  recipe_update?: { revision: string; fields: AppActionField[]; compose: string };
  config_revision?: string;
  compose_changed?: boolean;
  config_error?: string;
  install_id: number;
  id: string;
  name: string;
  instance_name: string;
  kind: 'container';
  deployment: 'container';
  version: string;
  service_status: string;
  installed_at: number;
  install_dir: string;
  web_ui: string;
  params: Record<string, string>;
  advanced: ContainerAdvancedConfig;
  docker_compose: string;
  raw_compose: string;
}

export interface StoreSettings {
  auto_sync_state: 'disabled' | 'scheduled' | 'retrying' | 'paused';
  last_sync_at: number;
  last_sync_success_at: number;
  last_sync_commit: string;
  last_sync_trigger: string;
  last_sync_mode: string;
  consecutive_failures: number;
  next_auto_sync_at: number;
  install_allow_port: boolean;
  upgrade_backup: boolean;
  upgrade_delete_image: boolean;
  uninstall_delete_backup: boolean;
  uninstall_delete_image: boolean;
  sync_repo_url: string;
  sync_branch: string;
  auto_sync_interval_hours: number;
  last_sync_status: string;
  last_sync_message: string;
  catalog_path: string;
  has_local_catalog: boolean;
}

interface WorkbenchTuneField {
  key: string;
  label?: string;
  section?: string;
  directive?: string;
  format?: string;
  unit?: string;
  hint?: string;
  default_value?: string;
  target?: string;
}

type TuneValues = Record<string, string>;

interface TuneScale {
  key: string;
  from?: string;
  factor?: number;
  divide?: number | string;
  min?: number;
  max?: number | string;
  step?: number;
  ceil?: boolean;
  suffix?: string;
}

export interface TunePreset {
  values: TuneValues;
  tiers?: { min_mb: number; values: TuneValues }[];
  scenarios?: { id: string; label: LocalizedText; values: TuneValues }[];
  scale?: TuneScale[];
}

interface TuneForm {
  groups: {
    id: string;
    label: LocalizedText;
    fields: {
      key: string;
      label: LocalizedText;
      type?: 'text' | 'textarea' | 'select' | 'password';
      placeholder?: string;
      options?: { label: LocalizedText; value: string }[];
    }[];
  }[];
  preset?: TunePreset;
}

export interface WorkbenchProfile {
  restart_required: boolean;
  config_revision: string;
  tune_sources: Record<string, string>;
  config_error?: string | null;
  version: string;
  editable: boolean;
  check_on_save: boolean;
  config_path: string;
  config_content: string;
  secondary_config_path: string;
  secondary_config_content: string;
  global_config_path?: string;
  global_config_content?: string;
  slow_log_path?: string;
  tune: Record<string, string>;
  tune_fields?: WorkbenchTuneField[];
  tuning_form?: TuneForm | null;
  secondary_label?: string;
  error_log_path: string;
}

export interface HostLimits {
  distro: DistroProfile;
  cpu_cores: number;
  memory_bytes: number;
  memory_mb: number;
  listening_tcp_ports?: number[];
  root_dir: string;
  host_ip: string;
}

export type DeleteReference =
  | { kind: 'app' | 'website'; name: string }
  | { kind: 'schedule'; name: string; id: number; revision: number };
