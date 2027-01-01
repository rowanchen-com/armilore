import { useCallback, useState } from 'react';
import { useRunningTask } from './use-instance-action';
import { AppWorkbench } from './workbench';
import { RuntimeReview } from './runtime-switch/review';
import { AppDialog } from './app-dialog';
import { AppInstallDialog } from './app-install-dialog';
import { DialogPresence } from '@/components/ui/dialog';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import type { Website } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { errorMessage } from '@/lib/api';
import { runtimeOptionsPath, type FastCgiRuntime } from '@/lib/apps/fastcgi';
import { compatibilityMessage, supportsRuntimeSwitch } from '@/lib/apps/instances';
import type { AppPackage, InstalledAppInstance, HostLimits, StoreSettings } from '@/lib/apps/types';

type Instance = InstalledAppInstance;
type Props = {
  hostLimits: HostLimits | null;
  storeSettings?: StoreSettings;
  onUpdated: () => Promise<void>;
  source: Instance;
  onClose: () => void;
  onRebuild?: () => void;
};
type Snapshot = {
  source: Instance;
  instances: Instance[];
  packages: AppPackage[];
  runtimes: FastCgiRuntime[];
  sourceBinding: string;
  sites: Website[];
  catalogError: string;
};

export function RuntimeSwitchDialog({
  hostLimits,
  storeSettings,
  source,
  onUpdated,
  onClose,
  onRebuild,
}: Props) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [version, setVersion] = useState('');
  const [install, setInstall] = useState<AppPackage>();
  const [task, setTask] = useState<{ id: number; title: string }>();
  const [manage, setManage] = useState<'status' | 'extensions'>();
  const [busy, setBusy] = useState(false);
  const { install_id, package: packageId, version: current } = source;
  const load = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      let catalogError = '';
      const [instances, sites, runtimes, packages] = await Promise.all([
        read<Instance[]>('/apps/installed'),
        read<Website[]>('/websites'),
        read<FastCgiRuntime[]>(runtimeOptionsPath),
        read<AppPackage[]>('/apps').catch((err: unknown) => {
          catalogError = errorMessage(err);
          return [];
        }),
      ]);
      signal.throwIfAborted();
      const fresh = instances.find(
        (item) =>
          item.install_id === install_id &&
          item.package === packageId &&
          item.version === current &&
          supportsRuntimeSwitch(item),
      );
      const from = runtimes.find(
        (item) =>
          item.install_id === install_id && item.package === packageId && item.version === current,
      );
      if (!fresh || !from) throw new Error(t('apps.runtimeChanged'));
      setSnapshot({
        source: fresh,
        sourceBinding: from.binding,
        instances,
        packages,
        runtimes,
        catalogError,
        sites: sites.filter(
          (site) =>
            site.site_type === 'php' &&
            site.php_install_id === install_id &&
            site.spec?.php === from.binding,
        ),
      });
    },
    [current, install_id, packageId, t],
  );
  const { loading, loadError, refresh } = usePolling(load, {
    trackProgress: false,
    delayMs: 0,
    pollMs: 0,
  });
  function reload() {
    setSnapshot(undefined);
    refresh();
  }

  const siblings =
    snapshot?.instances.filter(
      (item) => item.package === packageId && item.deployment === source.deployment,
    ) ?? [];
  const catalog = snapshot?.packages.find(
    (pkg) =>
      pkg.id === packageId &&
      pkg.deployment === source.deployment &&
      pkg.actions.some((a) => a.id === 'install' && a.resource === 'version'),
  );
  const versions = [
    ...new Set([
      ...siblings.map((item) => item.version),
      ...(catalog?.unavailable ? [] : (catalog?.versions ?? [])),
    ]),
  ].filter((item) => item && item !== current);
  const selected = versions.includes(version) ? version : '';
  const matches = siblings.filter((item) => item.version === selected);
  const target = matches[0];
  const destination = snapshot?.runtimes.find(
    (item) =>
      item.install_id === target?.install_id &&
      item.package === packageId &&
      item.version === selected,
  );
  const blocked =
    matches.length > 1 ||
    (target && (!destination || !supportsRuntimeSwitch(target))) ||
    siblings.filter((item) => item.version === current).length !== 1;
  const running =
    siblings.find((item) => item.running_task_id)?.running_task_id ?? catalog?.running_task_id;
  useRunningTask(task || manage || install ? null : running, async () => {
    refresh();
    await onUpdated();
  });

  const taskView = task && (
    <TaskLogDialog
      taskId={task.id}
      title={task.title}
      onNavigate={onClose}
      onCompleted={() => void onUpdated()}
      onClose={() => {
        setTask(undefined);
        reload();
      }}
    />
  );
  const installView = !taskView && install && snapshot && (
    <AppInstallDialog
      app={install}
      storeSettings={storeSettings}
      allApps={snapshot.packages}
      installedInstances={snapshot.instances}
      hostLimits={hostLimits}
      onClose={() => setInstall(undefined)}
      onTaskStarted={(id, title) => setTask({ id, title })}
    />
  );

  const manageView = !taskView && !installView && manage && target && snapshot && (
    <AppWorkbench
      instances={snapshot.instances}
      instance={target}
      pkg={catalog ?? null}
      hostLimits={hostLimits}
      initialTab={manage}
      onUpdated={async () => {
        refresh();
        await onUpdated();
      }}
      onClose={() => {
        setManage(undefined);
        reload();
      }}
    />
  );
  const canManageExtensions = target?.actions.some(
    (action) => action.id === 'add' && action.fields?.some((f) => f.key === 'extensions'),
  );
  const switchView = !taskView && !installView && !manageView && (
    <AppDialog
      title={t('apps.runtimeOptions') + ' · ' + source.app_name + ' ' + current}
      busy={busy}
      onClose={onClose}
      actions={
        <Button variant="outline" size="sm" disabled={busy || loading} onClick={reload}>
          {t('common.refresh')}
        </Button>
      }
    >
      <div className="min-h-0 min-w-0 flex-auto space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
        {loadError ? (
          <p role="alert" className="text-destructive">
            {loadError}
          </p>
        ) : !snapshot || loading ? (
          <Spinner />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <label className="min-w-48 flex-1 space-y-1.5">
                <span className="font-medium">{t('siteBatch.php')}</span>
                <NativeSelect
                  value={selected}
                  onChange={(e) => setVersion(e.target.value)}
                  disabled={busy || !!running}
                >
                  <NativeSelectOption value="">{t('apps.chooseRuntime')}</NativeSelectOption>
                  {versions.map((v) => (
                    <NativeSelectOption key={v} value={v}>
                      {v} ·{' '}
                      {t(
                        siblings.some((item) => item.version === v)
                          ? 'apps.installed'
                          : 'apps.installNew',
                      )}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              {target && !blocked && !running && target.can_operate && (
                <Button
                  variant="outline"
                  className="self-end"
                  disabled={busy}
                  onClick={() =>
                    setManage(destination?.ready && canManageExtensions ? 'extensions' : 'status')
                  }
                >
                  {t(
                    destination?.ready && canManageExtensions
                      ? 'apps.tab.extensions'
                      : 'apps.tab.status',
                  )}{' '}
                  · {selected}
                </Button>
              )}
            </div>
            {snapshot.catalogError && (
              <p className="text-destructive" role="alert">
                {snapshot.catalogError}
              </p>
            )}
            {catalog?.unavailable && (
              <p className="text-muted-foreground" role="status">
                {compatibilityMessage(t, catalog.unavailable)}
              </p>
            )}
            {running ? (
              <div className="flex items-center justify-between gap-2">
                <span role="status">{t('apps.taskRunning')}</span>
                <Button
                  variant="outline"
                  onClick={() => setTask({ id: running, title: source.app_name })}
                >
                  {t('apps.taskLogTitle')} · #{running}
                </Button>
              </div>
            ) : !versions.length ? (
              !catalog?.unavailable && <p>{t('apps.noRuntime')}</p>
            ) : !selected ? (
              <p className="text-muted-foreground">
                {t('apps.switchScope', { count: snapshot.sites.length })}
              </p>
            ) : blocked ? (
              <p role="alert" className="text-destructive">
                {t('apps.runtimeChanged')}
              </p>
            ) : target &&
              !destination?.ready &&
              !destination?.pools.some((pool) => pool.ready && pool.owner_id === null) ? (
              <p role="alert" className="text-destructive">
                {t('apps.runtimeStopped')}
              </p>
            ) : (
              <RuntimeReview
                key={destination?.binding ?? selected}
                sourceBinding={snapshot.sourceBinding}
                runtime={destination}
                source={snapshot.source}
                sites={snapshot.sites}
                target={target}
                version={selected}
                catalog={catalog}
                busy={busy}
                setBusy={setBusy}
                onInstall={setInstall}
                onTaskStarted={(id, title) => setTask({ id, title })}
                onClose={onClose}
              />
            )}
          </>
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-5 py-3">
        {onRebuild && snapshot?.source.actions.some((action) => action.id === 'upgrade') && (
          <Button
            variant="outline"
            disabled={busy || !!running || !snapshot || !!loadError || loading}
            onClick={onRebuild}
          >
            {t('apps.rebuild')} · {current}
          </Button>
        )}
        <Button className="ml-auto" variant="outline" disabled={busy} onClick={onClose}>
          {t('common.close')}
        </Button>
      </footer>
    </AppDialog>
  );
  return (
    <>
      <DialogPresence>{switchView}</DialogPresence>
      <DialogPresence>{taskView}</DialogPresence>
      <DialogPresence>{installView}</DialogPresence>
      <DialogPresence>{manageView}</DialogPresence>
    </>
  );
}
