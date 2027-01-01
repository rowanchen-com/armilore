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

export function canManageRecipe(instance: InstalledAppInstance) {
  return instance.deployment === 'standalone' || !instance.runner_available;
}

export function supportsRuntimeSwitch(instance: InstalledAppInstance) {
  return (
    canManageRecipe(instance) &&
    !!instance.version &&
    instance.capabilities.includes('runtime.fastcgi') &&
    instance.actions.some((action) => action.id === 'install' && action.resource === 'version')
  );
}

/** Recovery uses the saved deployment even if the catalog no longer offers upgrades. */
export function instanceVersionAction(
  instance: InstalledAppInstance,
): 'apps.runtimeOptions' | 'apps.upgrade' | 'apps.rollback' | null {
  if (supportsRuntimeSwitch(instance)) return 'apps.runtimeOptions';
  if (!instance.runner_available) return null;
  if (!instance.catalog_missing && instance.actions.some((action) => action.id === 'upgrade'))
    return 'apps.upgrade';
  if (isContainerApp(instance) && instance.actions.some((action) => action.id === 'rollback'))
    return 'apps.rollback';
  return null;
}

export function extensionPath(instance: InstalledAppInstance) {
  return `/apps/installed/${instance.install_id}/extensions`;
}

export function instanceTools(instance: InstalledAppInstance, serviceIds: readonly string[]) {
  return instance.actions.filter(
    (action) =>
      !['install', 'upgrade', 'uninstall', 'logs', 'rollback'].includes(action.id) &&
      !serviceIds.includes(action.id),
  );
}

export function isLocalSql(instance: InstalledAppInstance) {
  return instance.deployment === 'standalone' && instance.capabilities.includes('database.sql');
}

export function instanceAccessUrl(
  instance: InstalledAppInstance,
  hostIp?: string,
  webUi = instance.web_ui,
) {
  if (webUi) return webUi;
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
  return isContainerApp(app) ? app.actual : `v${app.actual}`;
}

export function instanceVersionLabel(
  instance: Pick<InstalledAppInstance, 'version' | 'image_tag'>,
  t: Translate,
) {
  if (instance.image_tag) return instance.image_tag;
  return instance.version ? `v${instance.version}` : t('apps.unknownVersion');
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

export function isContainerApp(app: Pick<AppPackage, 'deployment'>): boolean {
  return app.deployment === 'container';
}

export function isMultiInstallApp(app: AppPackage): boolean {
  if (isContainerApp(app)) return true;
  const install = app.actions.find((a) => a.id === 'install');
  return install?.resource === 'version';
}

export function containerBaseName(packageId: string): string {
  return packageId.replace(/-docker$/, '');
}

export function resolveMountPath(
  rawPath: string,
  rootDir?: string,
  instance?: InstalledAppInstance,
): string {
  const cleanRoot = (rootDir || '/opt/armilore').replace(/[\\/]+$/, '');
  const path = rawPath.replace('${ARMILORE_ROOT}', cleanRoot);
  if (instance?.install_dir && isContainerApp(instance)) {
    // Archived manifests may use the package ID instead of the current default name.
    for (const name of [instance.package, containerBaseName(instance.package)]) {
      const template = `${cleanRoot}/docker/apps/${name}`;
      if (path === template || path.startsWith(template + '/')) {
        return instance.install_dir + path.slice(template.length);
      }
    }
  }
  return path;
}
