/**
 * App Store catalog types, multi-instance types, store settings, native deep-management
 * profiles, Compose line diff helper, password generator, and task streaming utilities.
 * Shapes mirror `src/catalog.rs`, `src/native_apps.rs`, and `src/http/handlers/apps.rs`.
 */
import { api } from '@/lib/api';
import type { Translate } from '@/lib/i18n';

export type LocalizedText = Record<string, string>;

export type AppActionFieldType = 'text' | 'password' | 'select' | 'multiple' | 'directory';

export interface AppActionField {
  key: string;
  label?: LocalizedText;
  hint?: LocalizedText;
  type: AppActionFieldType;
  required: boolean;
  default?: string;
  options?: string[];
  display?: Record<string, LocalizedText>;
  pattern?: string;
  choices?: string;
  version_default?: boolean;
}

export interface AppAction {
  id: string;
  destructive: boolean;
  label: LocalizedText;
  resource?: string;
  fields?: AppActionField[];
}

export interface AppMount {
  host: string;
  container?: string;
  description?: LocalizedText;
}

export interface AppCompatibility {
  min_panel: string;
  os: string[];
  architectures: string[];
  distributions: string[];
}

export interface AppLifecycle {
  verify: string;
  rollback: string;
  upgrade_scope?: '' | 'major' | 'series';
}

export interface AppAlternative {
  deployment: string;
  description?: LocalizedText;
  compatibility?: AppCompatibility;
  lifecycle?: AppLifecycle;
  mounts?: AppMount[];
  actions: AppAction[];
}

export interface AppPreference {
  package: string;
  home: boolean;
  position: number;
  ignored_update?: string;
}

export interface ContainerAdvancedConfig {
  container_name: string;
  allow_port: boolean;
  specify_ip: string;
  restart_policy: 'always' | 'unless-stopped' | 'on-failure' | 'no';
  cpu_quota: number;
  memory_limit: number;
  memory_unit: 'M' | 'G';
  pull_image: boolean;
  edit_compose: boolean;
}

export interface AppPackage {
  id: string;
  name: string;
  version: string;
  versions: string[];
  group: string;
  kind: string;
  deployment: string;
  homepage: string;
  description: LocalizedText;
  capabilities: string[];
  compatibility?: AppCompatibility;
  lifecycle?: AppLifecycle;
  requires?: string[];
  conflicts?: string[];
  mounts?: AppMount[];
  actions: AppAction[];
  alternatives?: AppAlternative[];
  installed: boolean;
  installed_count: number;
  deep_manage: boolean;
  state: string;
  service_status: string;
  instance_name: string;
  actual?: string;
  update?: string;
  port?: string;
  web_ui?: string;
  install_dir?: string;
  installed_at?: number;
  running_task_id?: number | null;
  has_logo: boolean;
  preference: AppPreference;
}

export interface InstalledAppInstance {
  build_method?: 'source' | 'prebuilt' | null;
  build_profile?: 'standard' | 'extended' | null;
  capabilities?: string[];
  adopted?: boolean;
  service_unit?: string;
  install_id: number;
  package: string;
  name: string;
  app_name: string;
  group: string;
  kind: string;
  deployment: string;
  version: string;
  latest_version: string;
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
  catalog_missing?: boolean;
  runner_available?: boolean;
  can_operate?: boolean;
  last_probed_at?: number;
  mounts: AppMount[];
  actions: AppAction[];
}

export function installationLabel(
  app: Pick<InstalledAppInstance, 'deployment' | 'build_method'>,
  t: Translate,
): string {
  if (app.build_method === 'source') return t('apps.deploy.source');
  if (app.build_method === 'prebuilt') return t('apps.deploy.prebuilt');
  switch (app.deployment) {
    case 'standalone':
      return t('apps.deploy.standalone');
    case 'container':
      return t('apps.deploy.container');
    case 'system':
      return t('apps.deploy.system');
    default:
      return app.deployment;
  }
}

/** An installed instance keeps its own deployment and form schema when the catalog is unavailable. */
export function packageForInstance(
  instance: InstalledAppInstance | null,
  catalog: AppPackage | null,
): AppPackage | null {
  if (!instance) return null;
  return {
    homepage: '',
    installed_count: 1,
    preference: { package: instance.package, home: instance.home, position: instance.sort_order },
    ...catalog,
    capabilities: instance.capabilities ?? catalog?.capabilities ?? [],
    id: instance.package,
    name: instance.app_name,
    kind: instance.kind,
    group: instance.group,
    deployment: instance.deployment,
    version: instance.latest_version || instance.version,
    actual: instance.version,
    versions: instance.versions,
    description: instance.description,
    actions: instance.actions,
    mounts: instance.mounts,
    has_logo: instance.has_logo,
    deep_manage: instance.deep_manage,
    service_status: instance.service_status,
    state: 'installed',
    instance_name: instance.name,
    installed: true,
    install_dir: instance.install_dir,
    installed_at: instance.installed_at,
    web_ui: instance.web_ui,
    port: instance.port,
    running_task_id: instance.running_task_id,
  };
}

export interface AppDetail {
  id: string;
  version: string;
  readme: string;
  docker_compose: string;
  default_port?: number | null;
  default_bind: string;
  image: string;
}

export interface AppSavedConfig {
  install_id?: number;
  id: string;
  name: string;
  instance_name: string;
  kind: string;
  deployment: string;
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
  install_allow_port: boolean;
  upgrade_backup: boolean;
  upgrade_delete_image: boolean;
  uninstall_delete_backup: boolean;
  uninstall_delete_image: boolean;
  sync_repo_url: string;
  sync_branch: string;
  auto_sync_interval_hours: number;
  last_sync_at: number;
  last_sync_success_at: number;
  last_sync_status: string;
  last_sync_commit: string;
  last_sync_message: string;
  last_sync_trigger: string;
  consecutive_failures: number;
  next_auto_sync_at: number;
  catalog_path: string;
}

export interface LoadMetric {
  name: string;
  value: string;
}

export interface PhpExtensionItem {
  slug: string;
  name: string;
  package: string;
  description: string;
  installed: boolean;
  core: boolean;
  manageable: boolean;
}

export interface WorkbenchTuneField {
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

export interface NativeAppProfile {
  app_id: string;
  version: string;
  supported: boolean;
  editable: boolean;
  config_path: string;
  config_content: string;
  secondary_config_path: string;
  secondary_config_content: string;
  tune: Record<string, string>;
  tune_fields?: WorkbenchTuneField[];
  load: LoadMetric[];
  error_log_path: string;
  error_log: string;
  extensions: PhpExtensionItem[];
  installed_versions: string[];
}

export interface HostLimits {
  cpu_cores: number;
  memory_bytes: number;
  memory_mb: number;
  root_dir: string;
  host_ip: string;
}

export interface DeleteReference {
  kind: string;
  name: string;
}

export function defaultContainerAdvanced(allowPort = false): ContainerAdvancedConfig {
  return {
    container_name: '',
    allow_port: allowPort,
    specify_ip: '',
    restart_policy: 'unless-stopped',
    cpu_quota: 0,
    memory_limit: 0,
    memory_unit: 'M',
    pull_image: true,
    edit_compose: false,
  };
}

export function isContainerApp(app: Pick<AppPackage, 'kind' | 'deployment'>): boolean {
  return app.kind === 'container' || app.deployment === 'container';
}

export function isMultiInstallApp(app: AppPackage): boolean {
  if (isContainerApp(app)) return true;
  const install = app.actions.find((a) => a.id === 'install');
  return install?.resource === 'version';
}

/** Picks `locale` from a manifest label map, preferring English when a non-Chinese translation is missing. */
export function pickLocalized(
  value: LocalizedText | undefined | null,
  locale: string,
  fallback: string,
): string {
  if (!value) return fallback;
  return (
    value[locale] ||
    (!locale.startsWith('zh') && value.en) ||
    value['zh-CN'] ||
    value.en ||
    fallback
  );
}

export function actionFieldOptions(app: AppPackage, field: AppActionField): string[] {
  if (field.options && field.options.length > 0) return field.options;
  if (field.choices === 'catalog/versions') {
    return app.versions?.length ? app.versions : [app.version];
  }
  return [];
}

export function buildInitialFieldValues(
  app: AppPackage,
  action: AppAction | undefined,
): Record<string, string> {
  const initial: Record<string, string> = {};
  for (const field of action?.fields ?? []) {
    let val = field.default ?? '';
    if (!val && field.required) {
      const options = actionFieldOptions(app, field);
      if (field.version_default) {
        val = app.versions?.[0] || app.version;
      } else if (field.type === 'select' && options.length > 1) {
        val = options[0];
      }
    }
    initial[field.key] = val;
  }
  return initial;
}

export function generateStrongPassword(length = 16): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789_!@%-+=';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function resolveMountPath(rawPath: string, rootDir?: string): string {
  const cleanRoot = (rootDir || '/opt/armilore').replace(/[\\/]+$/, '');
  return rawPath.replace('${ARMILORE_ROOT}', cleanRoot);
}

export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

/** Lightweight LCS line diff for Compose template vs custom override comparison. */
export function computeLineDiff(original: string, modified: string): DiffLine[] {
  const a = original.replace(/\r\n/g, '\n').split('\n');
  const b = modified.replace(/\r\n/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'del', text: a[i] });
      i++;
    } else {
      result.push({ kind: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) result.push({ kind: 'del', text: a[i++] });
  while (j < n) result.push({ kind: 'add', text: b[j++] });
  return result;
}

const TASK_POLL_INTERVAL_MS = 800;
const TASK_POLL_TIMEOUT_MS = 31 * 60 * 1000;

export type TaskOutcome = 'success' | 'failed' | 'timeout' | 'cancelled';

export interface TaskPollResult {
  outcome: TaskOutcome;
  status?: string;
  output: string;
}

export async function waitForTaskWithOutput(
  taskId: number,
  isCancelled: () => boolean = () => false,
  onOutput?: (output: string) => void,
): Promise<TaskPollResult> {
  const deadline = Date.now() + TASK_POLL_TIMEOUT_MS;
  let lastOutput = '';
  while (!isCancelled()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { outcome: 'timeout', output: lastOutput };
    const task = await api.get<{ id: number; status: string; output?: string }>(
      `/tasks/${taskId}`,
      true,
    );
    if (task?.output) {
      lastOutput = task.output;
      onOutput?.(task.output);
    }
    if (task && task.status !== 'running') {
      return {
        outcome: task.status === 'success' ? 'success' : 'failed',
        status: task.status,
        output: lastOutput,
      };
    }
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, Math.min(TASK_POLL_INTERVAL_MS, remaining));
    });
  }
  return { outcome: 'cancelled', output: lastOutput };
}

export async function waitForTask(
  taskId: number,
  isCancelled: () => boolean = () => false,
): Promise<TaskOutcome> {
  const res = await waitForTaskWithOutput(taskId, isCancelled);
  return res.outcome;
}
