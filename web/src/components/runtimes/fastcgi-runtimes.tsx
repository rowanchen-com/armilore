import { lazy, Suspense, useCallback, useState } from 'react';
import { Broom, Plus, Stack } from '@phosphor-icons/react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AppInstallDialog } from '@/components/apps/app-install-dialog';
import { AppParamsDialog } from '@/components/apps/app-params-dialog';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDialog } from '@/components/apps/app-upgrade-dialog';
import { DeploymentRebuild } from '@/components/apps/deployment-rebuild';
import { useAppCatalog } from '@/components/apps/use-app-catalog';
import { AppWorkbench } from '@/components/apps/workbench';
import { LoadStatus } from '@/components/common/load-status';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { DockerPruneDialog } from '@/components/containers/docker-prune-dialog';
import type { DockerTask } from '@/components/containers/use-docker-task';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { DialogPresence } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTablePage } from '@/hooks/use-table-page';
import { api, errorMessage } from '@/lib/api';
import { compatibilityMessage, seriesRuntime } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { dockerList, type DockerList } from '@/lib/docker/api';
import type { DockerRow } from '@/lib/docker/resources';
import { ExtensionPresetsDialog } from './extension-presets-dialog';
import { RuntimeRow, type RuntimeDialog, type RuntimeView } from './runtime-row';

const ContainerExecDialog = lazy(async () => ({
  default: (await import('@/components/containers/container-exec-dialog')).ContainerExecDialog,
}));

function isRuntime(item: { capabilities: string[] }) {
  return (
    item.capabilities.includes('runtime.fastcgi') ||
    item.capabilities.includes('runtime.extensions')
  );
}

function initialView(view: string | null): RuntimeView {
  return view === 'logs' || view === 'extensions' || view === 'tune' || view === 'config'
    ? view
    : 'status';
}

function useRuntimeContainers() {
  const [inventory, setInventory] = useState<DockerList>();
  const status = usePolling(
    useCallback(async (_: PollFetcher, signal: AbortSignal) => {
      const result = await dockerList('containers', undefined, signal, 'background');
      signal.throwIfAborted();
      setInventory(result);
    }, []),
    { pollMs: 30000, timeoutMs: 30000 },
  );
  // Match by Compose project, including user-defined container names and locally rebuilt images.
  const groups = new Map<string, DockerRow[]>();
  if (!status.loadError) {
    for (const container of inventory?.containers ?? []) {
      const project = container.ComposeProject;
      if (!project) continue;
      const group = groups.get(project) ?? [];
      group.push(container);
      groups.set(project, group);
    }
  }
  return { ...status, inventory, groups };
}

export function FastCgiRuntimes() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const catalog = useAppCatalog({ pollIdle: true, trackProgress: true });
  const docker = useRuntimeContainers();
  const { apps, installed, instancesLoaded, instancesReady, storeSettings, hostLimits, pkgById } =
    catalog;
  const [query, setQuery] = useState('');
  const [packageId, setPackageId] = useState<string>();
  const [install, setInstall] = useState<string | null>(null);
  const [presetSource, setPresetSource] = useState<string | null>(null);
  const [prune, setPrune] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [dialog, setDialog] = useState<{ id: number; kind: RuntimeDialog }>();
  const [terminal, setTerminal] = useState<{ target: string; name: string }>();
  const [task, setTask] = useState<{ id: number; title: string }>();

  const packages = apps.filter(isRuntime);
  const source =
    packages.find((app) => app.id === packageId) ??
    packages.find((app) => !app.unavailable && app.extensions) ??
    packages.find((app) => !app.unavailable) ??
    packages[0];
  const canInstall =
    source && !source.unavailable && source.actions.some(({ id }) => id === 'install');
  const hasPresets = source?.capabilities.includes('runtime.extensions') && !!source.extensions;
  const presets = pkgById(presetSource)?.extensions;
  const runtimes = installed.filter(isRuntime);
  const requested = params.get('instance');
  const selected = instancesReady
    ? runtimes.find((item) => String(item.install_id) === requested)
    : undefined;
  const active = runtimes.find((item) => item.install_id === dialog?.id);
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? runtimes.filter((item) =>
        [
          item.name,
          item.app_name,
          item.version,
          item.image_tag,
          item.install_dir,
          item.fastcgi_socket,
          item.port,
        ].some((value) => value?.toLowerCase().includes(needle)),
      )
    : runtimes;
  const { rows, pagination } = useTablePage(matches, needle, 'runtimes.fastcgi');
  const dockerError =
    docker.loadError ||
    docker.inventory?.error ||
    (docker.inventory?.available === false ? t('containers.dockerUnavailable') : '');

  function refresh() {
    catalog.handleRefresh();
    docker.refresh();
  }
  async function onUpdated() {
    await Promise.all([catalog.loadAll(), docker.refreshSilent()]);
  }
  function showTask(id: number, title: string) {
    setTask({ id, title });
    void catalog.loadAll();
  }
  function closeWorkbench() {
    setParams({ tab: 'php' }, { replace: true });
  }
  function openDialog(item: InstalledAppInstance, kind: RuntimeDialog) {
    if (requested !== null) closeWorkbench();
    setDialog({ id: item.install_id, kind });
  }
  const actionProps = {
    pkg: pkgById(active?.package ?? null),
    onTaskStarted: showTask,
    onClose: () => setDialog(undefined),
  };

  return (
    <div className="space-y-grid">
      {((source?.capabilities.includes('runtime.fastcgi') &&
        source.lifecycle?.upgrade_scope === 'series') ||
        runtimes.some(seriesRuntime)) && (
        <Alert>
          <AlertDescription>{t('apps.seriesRebuild')}</AlertDescription>
        </Alert>
      )}
      <LoadStatus
        ready={instancesLoaded}
        error={catalog.loadError}
        refreshing={catalog.refreshing}
        onRefresh={refresh}
      />
      {dockerError && (
        <LoadStatus
          ready
          error={dockerError}
          refreshing={docker.loading}
          onRefresh={docker.refresh}
        />
      )}
      {instancesReady && requested !== null && !selected && (
        <Alert variant="warning">
          <AlertDescription className="flex items-center justify-between gap-2">
            {t('apps.runtimeChanged')}
            <Button size="sm" variant="outline" onClick={closeWorkbench}>
              {t('common.close')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {packages.length > 1 && (
              <NativeSelect
                aria-label={t('nav.runtimes')}
                value={source.id}
                wrapperClassName="w-44 max-w-full"
                onChange={(event) => setPackageId(event.target.value)}
              >
                {packages.map((app) => (
                  <NativeSelectOption value={app.id} key={app.id}>
                    {app.name} · {app.id}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            <Button
              disabled={!instancesReady || !canInstall || catalog.syncing}
              onClick={() => setInstall(source.id)}
            >
              <Plus className="size-4" weight="bold" />
              {t('common.create')}
            </Button>
            <Button
              variant="outline"
              disabled={!hasPresets}
              onClick={() => setPresetSource(source.id)}
            >
              <Stack className="size-4" />
              {t('runtimes.presets')}
            </Button>
            <Button
              variant="outline"
              disabled={!docker.inventory?.writable || !!dockerError || pruning}
              onClick={() => setPrune(true)}
            >
              <Broom className="size-4" />
              {t('containers.pruneCache')}
            </Button>
          </div>
          <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
            <SearchField value={query} onChange={setQuery} label={t('runtimes.search')} />
            <RefreshButton
              compact
              loading={catalog.refreshing || docker.loading}
              onClick={refresh}
            />
          </div>
          {catalog.loaded && (!canInstall || !hasPresets) && (
            <p className="w-full text-xs text-muted-foreground">
              {compatibilityMessage(t, source?.unavailable) || t('runtimes.syncHint')}
            </p>
          )}
        </CardHeader>
        {instancesLoaded && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('fs.folder')}</TableHead>
                <TableHead>{t('apps.version')}</TableHead>
                <TableHead>{t('containers.image')}</TableHead>
                <TableHead>{t('runtimes.endpoint')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('apps.tab.logs')}</TableHead>
                <TableHead>{t('apps.installedAt')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((item) => (
                <RuntimeRow
                  key={item.install_id}
                  item={item}
                  containers={docker.groups.get('armilore-' + item.name) ?? []}
                  onView={(view) =>
                    setParams(
                      { tab: 'php', instance: String(item.install_id), view },
                      { replace: true },
                    )
                  }
                  onDialog={(kind) => openDialog(item, kind)}
                  onTerminal={(target, name) => setTerminal({ target, name })}
                  onTask={showTask}
                />
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={9} className="py-12 text-center text-muted-foreground">
                    {t(needle ? 'common.noResults' : 'common.empty')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
        {pagination && <TablePagination {...pagination} />}
      </Card>

      <AppInstallDialog
        app={pkgById(install)}
        allApps={apps}
        installedInstances={installed}
        storeSettings={storeSettings}
        hostLimits={hostLimits}
        onClose={() => setInstall(null)}
        onSwitchApp={(target) => setInstall(target.id)}
        onTaskStarted={showTask}
      />
      <AppWorkbench
        instances={runtimes}
        instance={selected ?? null}
        pkg={pkgById(selected?.package ?? null)}
        hostLimits={hostLimits}
        initialTab={initialView(params.get('view'))}
        onClose={closeWorkbench}
        onUpdated={onUpdated}
        onOpenParams={(item) => openDialog(item, 'edit')}
        onOpenUpgrade={(item) => openDialog(item, 'upgrade')}
        onOpenUninstall={(item) => openDialog(item, 'uninstall')}
      />
      <AppParamsDialog
        {...actionProps}
        instance={dialog?.kind === 'edit' ? (active ?? null) : null}
        initialEdit
        hostLimits={hostLimits}
        onUpdated={onUpdated}
      />
      <AppUpgradeDialog
        {...actionProps}
        instance={dialog?.kind === 'upgrade' ? (active ?? null) : null}
        storeSettings={storeSettings}
      />
      <DialogPresence>
        {dialog?.kind === 'rebuild' && active && (
          <DeploymentRebuild
            instance={active}
            onClose={actionProps.onClose}
            onUpdated={onUpdated}
            onSettings={() => openDialog(active, 'edit')}
          />
        )}
      </DialogPresence>
      <AppUninstallDialog
        {...actionProps}
        instance={dialog?.kind === 'uninstall' ? (active ?? null) : null}
        storeSettings={storeSettings}
      />
      <DialogPresence>
        {presets && (
          <ExtensionPresetsDialog catalog={presets} onClose={() => setPresetSource(null)} />
        )}
      </DialogPresence>
      <DialogPresence>
        {prune && (
          <DockerPruneDialog
            action="builder.prune"
            pending={pruning}
            close={() => setPrune(false)}
            submit={async (request, options) => {
              if (pruning) return false;
              setPruning(true);
              try {
                const result = await api.post<DockerTask>('/containers/action', request);
                options?.onQueued?.(result);
                showTask(result.id, t('containers.pruneCache'));
                return true;
              } catch (error) {
                toast.error(errorMessage(error));
                return false;
              } finally {
                setPruning(false);
              }
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {terminal && (
          <Suspense fallback={null}>
            <ContainerExecDialog {...terminal} onClose={() => setTerminal(undefined)} />
          </Suspense>
        )}
      </DialogPresence>
      <TaskLogDialog
        taskId={task?.id ?? null}
        title={task?.title}
        onClose={() => {
          setTask(undefined);
          void onUpdated();
        }}
        onCompleted={() => void onUpdated()}
      />
    </div>
  );
}
