import type { Translate } from '@/lib/i18n';
import type { AppPackage, InstalledAppInstance } from './types';

export function compatibilityMessage(t: Translate, issue: AppPackage['unavailable']) {
  if (!issue) return '';
  if (issue === 'host') return t('sysx.hostUnsupported');
  return t(issue === 'panel' ? 'apps.panelMismatch' : 'apps.platformMismatch');
}

export interface BackupMount {
  volume: boolean;
  source: string;
  targets: string[];
}

export function backupMountLabel(t: Translate, mount: BackupMount) {
  const kind = t(mount.volume ? 'containers.volume' : 'containers.localVolume');
  return kind + ' · ' + mount.source + ' → ' + mount.targets.join(', ');
}

export function instanceLink(packageId: string, installId: number) {
  return '/apps?tab=installed&focus=' + encodeURIComponent(packageId) + '&instance=' + installId;
}

export function seriesRuntime(instance: InstalledAppInstance) {
  return instance.capabilities.includes('runtime.fastcgi') && instance.upgrade_scope === 'series';
}

// The server filters and sorts eligible releases. Keep old inventory and
// mismatched image tags out of the rebuild picker as well.
export function runtimePatches(instance: InstalledAppInstance) {
  if (
    !seriesRuntime(instance) ||
    instance.catalog_missing ||
    instance.image_tag !== instance.version
  )
    return [];
  const series = instance.version.match(/^\d+\.\d+\./)?.[0];
  return series
    ? instance.versions.filter((v) => v.startsWith(series) && v !== instance.version)
    : [];
}

/** Recovery uses the saved deployment even if the catalog no longer offers upgrades. */
export function instanceVersionAction(
  instance: InstalledAppInstance,
): 'apps.upgrade' | 'apps.rollback' | null {
  if (!instance.runner_available) return null;
  if (
    !instance.capabilities.includes('runtime.fastcgi') &&
    !instance.catalog_missing &&
    instance.actions.some((action) => action.id === 'upgrade')
  )
    return 'apps.upgrade';
  if (instance.actions.some((action) => action.id === 'rollback')) return 'apps.rollback';
  return null;
}

const dedicatedActions = new Set([
  'install',
  'upgrade',
  'uninstall',
  'logs',
  'rollback',
  'status-metrics',
  'modules-list',
  'modules-apply',
  'https-guard-get',
  'https-guard-set',
  'extensions-list',
  'extensions-apply',
  'extension-install',
  'extension-uninstall',
]);

export function instanceTools(instance: InstalledAppInstance, serviceIds: readonly string[]) {
  return instance.actions.filter(
    (action) => !dedicatedActions.has(action.id) && !serviceIds.includes(action.id),
  );
}

export function isLocalSql(instance: InstalledAppInstance) {
  return instance.capabilities.includes('database.sql');
}

export function isWebEngine(instance: InstalledAppInstance) {
  return instance.capabilities.some(
    (capability) => capability === 'web.nginx' || capability === 'web.openresty',
  );
}

export function instancePorts(instance: InstalledAppInstance) {
  const ports = new Set([
    ...(instance.ports ?? []),
    Number(instance.port),
    Number(instance.fpm_port),
    Number(instance.https_port),
  ]);
  return [...ports].filter((port) => Number.isInteger(port) && port > 0 && port <= 65535);
}

export function validWebUI(value: string) {
  if (!value) return true;
  if (
    !/^https?:\/\/[^/\\]/i.test(value) ||
    /\s/.test(value) ||
    new TextEncoder().encode(value).length > 2048 ||
    !URL.canParse(value)
  )
    return false;
  const parsed = new URL(value);
  return !!parsed.hostname && !parsed.username && !parsed.password;
}

export function instanceAccessUrl(
  instance: InstalledAppInstance,
  hostIp?: string,
  webUi = instance.web_ui,
) {
  if (webUi) return validWebUI(webUi) ? webUi : '';
  const { group, capabilities, port } = instance;
  if (!hostIp || !port || group === 'database' || group === 'cache') return '';
  const nonHttp = capabilities.some(
    (cap) => cap.startsWith('database.') || cap.startsWith('cache.') || cap === 'runtime.fastcgi',
  );
  if (nonHttp) return '';
  const host = hostIp.includes(':') && !hostIp.startsWith('[') ? `[${hostIp}]` : hostIp;
  return `http://${host}:${port}`;
}

export function packageVersionLabel(app: AppPackage, t: Translate) {
  if (!app.installed) return app.version ? `v${app.version}` : t('apps.unknownVersion');
  if (!app.actual)
    return t(app.installed_count > 1 ? 'apps.multipleVersions' : 'apps.unknownVersion');
  return app.actual;
}

export function instanceVersionLabel(
  instance: Pick<InstalledAppInstance, 'version' | 'image_tag'>,
  t: Translate,
) {
  if (instance.image_tag) return instance.image_tag;
  return instance.version ? `v${instance.version}` : t('apps.unknownVersion');
}

/** An installed instance keeps its own deployment and form schema when the catalog is unavailable. */
export function packageForInstance(
  instance: InstalledAppInstance | null,
  catalog: AppPackage | null,
): AppPackage | null {
  if (!instance) return null;
  return {
    homepage: '',
    ...catalog,
    installed_count: 1,
    unavailable: instance.unavailable,
    capabilities: instance.capabilities,
    id: instance.package,
    name: instance.app_name,
    kind: instance.kind,
    group: instance.group,
    deployment: instance.deployment,
    version: instance.latest_version || instance.version,
    actual: instance.image_tag || instance.version,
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

export function resolveMountPath(
  rawPath: string,
  rootDir: string | undefined,
  instanceName: string,
): string {
  const cleanRoot = (rootDir || '/opt/armilore').replace(/[\\/]+$/, '');
  const path = rawPath.replaceAll('${ARMILORE_ROOT}', cleanRoot);
  return path.replaceAll('${ARMILORE_INSTANCE_NAME}', instanceName);
}
