import { DialogPresence } from '@/components/ui/dialog';
import { useAppNavigation } from '@/components/apps/use-app-navigation';
import { LoadStatus } from '@/components/common/load-status';
import { useInstanceOrder } from '@/components/apps/use-instance-order';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudArrowDown as CloudDownload,
  ArrowCircleUp,
  BellSlash,
  DotsSixVertical as GripVertical,
  Plus,
  Storefront as Store,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { AppDetailDialog } from '@/components/apps/app-detail-dialog';
import { AppInstallDialog } from '@/components/apps/app-install-dialog';
import { AppLogo } from '@/components/apps/app-logo';
import { DeploymentRebuild } from '@/components/apps/deployment-rebuild';
import { AppParamsDialog } from '@/components/apps/app-params-dialog';
import { AppStoreSettings, type StoreSyncSource } from '@/components/apps/app-store-settings';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDialog } from '@/components/apps/app-upgrade-dialog';
import {
  InstalledAppCard,
  type CardAction,
  type CardDialog,
} from '@/components/apps/installed-app-card';
import { AppBackupDialog } from '@/components/apps/app-backup-dialog';
import { InstalledUpdates } from '@/components/apps/installed-updates';
import { AppWorkbench } from '@/components/apps/workbench';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import { appLogoGeneration } from '@/lib/apps/logo-cache';
import { packageVersionLabel, runtimePatches } from '@/lib/apps/instances';
import { hasUpdate, setIgnored } from '@/lib/apps/updates';
import { pickLocalized } from '@/lib/apps/fields';
import { type InstalledAppInstance } from '@/lib/apps/types';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const ContainerExecDialog = lazy(async () => ({
  default: (await import('@/components/containers/container-exec-dialog')).ContainerExecDialog,
}));

const GROUP_LABEL_KEYS: Record<string, MessageKey> = {
  cert: 'apps.group.cert',
  container: 'apps.group.container',
  database: 'apps.group.database',
  runtime: 'apps.group.runtime',
  system: 'apps.group.system',
  web: 'apps.group.web',
};

export function AppsPage() {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const navigation = useAppNavigation();
  const {
    tab,
    group: requestedGroup,
    query,
    setQuery,
    showList,
    selected,
    focus,
    multiple,
  } = navigation;
  const focusedCardRef = useRef<HTMLDivElement | null>(null);

  const [queueingSync, setQueueingSync] = useState(false);

  const {
    loaded,
    loadError,
    instancesReady,
    instancesLoaded,
    syncing: syncRunning,
    markSyncing,
    apps,
    installed,
    storeSettings,
    hostLimits,
    refreshing,
    pkgById,
    instById,
    loadAll,
    handleRefresh,
    updateSettings,
  } = navigation.catalog;
  const syncing = queueingSync || syncRunning;
  const {
    canSort,
    sortMode,
    sortDraft,
    setDragInstallId,
    savingOrder,
    enterSortMode,
    cancelSortMode,
    confirmSortOrder,
    moveSortItem,
    dropSortItem,
  } = useInstanceOrder(installed, loadAll);

  // Store IDs so open dialogs follow the latest catalog data.
  const [detailId, setDetailId] = useState<string | null>(null);
  const [installId, setInstallId] = useState<string | null>(null);
  const [paramsState, setParamsState] = useState<{ installId: number; edit?: boolean } | null>(
    null,
  );
  const [rebuild, setRebuild] = useState<{ id: number; release?: string }>();
  const [upgradeInstallId, setUpgradeInstallId] = useState<number | null>(null);
  const [updatesOpen, setUpdatesOpen] = useState<'available' | 'ignored'>();
  const [cardDialog, setCardDialog] = useState<{ id: number; kind: CardDialog }>();
  const updates = installed.filter(hasUpdate);
  const updateCount = updates.filter((item) => !item.update.ignored).length;
  const ignoredCount = updates.length - updateCount;
  const [uninstallInstallId, setUninstallInstallId] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<{ id: number; title: string } | null>(null);

  const [operating, setOperating] = useState<Set<number>>(new Set());
  const showInstalledActions = tab === 'installed' && isAdmin && installed.length > 0;
  const sortActive = showInstalledActions && canSort && sortMode && !focus;
  const focusedId = selected?.install_id ?? navigation.install?.id;
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (tab !== 'installed') return;
    const tick = () => setNow(Date.now() / 1000);
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, [tab]);

  useEffect(() => {
    if (focusedId) focusedCardRef.current?.scrollIntoView({ block: 'nearest' });
  }, [focusedId]);

  const groups = useMemo(() => {
    const source = tab === 'installed' ? installed : apps;
    const set = new Set<string>();
    for (const item of source) if (item.group) set.add(item.group);
    return [
      'all',
      ...(tab === 'installed' && isAdmin && source.length ? ['upgradable'] : []),
      ...Array.from(set).sort(),
    ];
  }, [tab, installed, apps, isAdmin]);

  const group = groups.includes(requestedGroup) ? requestedGroup : 'all';
  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return apps.filter((a) => {
      if (group !== 'all' && a.group !== group) return false;
      if (!q) return true;
      const desc = pickLocalized(a.description, locale, '');
      return (
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.capabilities.some((capability) => capability.toLowerCase().includes(q)) ||
        desc.toLowerCase().includes(q)
      );
    });
  }, [apps, group, query, locale]);

  const filteredInstalled = useMemo(() => {
    if (sortActive) return sortDraft;
    const q = query.trim().toLowerCase();
    return installed.filter((inst) => {
      if (multiple && inst.package !== focus) return false;
      if (
        group === 'upgradable'
          ? !hasUpdate(inst) || inst.update.ignored
          : group !== 'all' && inst.group !== group
      )
        return false;
      if (!q) return true;
      const desc = pickLocalized(inst.description, locale, '');
      return (
        inst.app_name.toLowerCase().includes(q) ||
        inst.package.toLowerCase().includes(q) ||
        inst.capabilities.some((capability) => capability.toLowerCase().includes(q)) ||
        inst.name.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q)
      );
    });
  }, [installed, sortActive, sortDraft, group, query, locale, multiple, focus]);

  async function handleSyncStore(mode: StoreSyncSource) {
    if (!isAdmin || syncing) return false;
    const generation = appLogoGeneration();
    setQueueingSync(true);
    try {
      const res =
        typeof mode === 'string'
          ? await api.post<{ id: number }>('/apps/sync', { mode })
          : await apiRequest<{ id: number }>('/apps/store/offline', {
              method: 'POST',
              headers: { 'Content-Type': 'application/gzip', 'X-Archive-Sha256': mode.digest },
              body: mode.archive,
            });
      if (generation !== appLogoGeneration()) return false;
      markSyncing();
      toast.success(t('apps.actionQueued'));
      setActiveTask({
        id: res.id,
        title: t(
          mode === 'local'
            ? 'apps.syncLocal'
            : mode === 'remote'
              ? 'apps.syncTaskTitle'
              : 'apps.importStore',
        ),
      });
      return true;
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) void loadAll();
      toast.error(errorMessage(err));
      return false;
    } finally {
      setQueueingSync(false);
    }
  }

  async function quickOperate(inst: InstalledAppInstance, action: CardAction) {
    if (
      operating.has(inst.install_id) ||
      (!isAdmin && (!inst.can_operate || !['start', 'stop', 'restart', 'reload'].includes(action)))
    )
      return;
    if (action === 'rebuild') {
      setRebuild({
        id: inst.install_id,
        release: runtimePatches(inst).find((v) => v === inst.latest_version),
      });
      return;
    }
    setOperating((prev) => new Set(prev).add(inst.install_id));
    try {
      if (action === 'home' || action === 'ignore') {
        if (action === 'home')
          await api.put('/apps/installed/' + inst.install_id + '/home', { home: !inst.home });
        else if (hasUpdate(inst)) await setIgnored(inst);
        await loadAll();
        return;
      }
      const labelMap: Record<typeof action, MessageKey> = {
        start: 'apps.start',
        stop: 'apps.stop',
        restart: 'apps.restart',
        reload: 'apps.reload',
        test: 'apps.checkConfig',
      };
      const label = t(labelMap[action]);
      const displayName =
        inst.name && inst.name !== inst.package ? `${inst.app_name} (${inst.name})` : inst.app_name;
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${inst.install_id}/operate`,
        { action },
      );
      toast.success(t('apps.actionQueued'));
      setActiveTask({ id: res.id, title: `${label} · ${displayName}` });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setOperating((prev) => {
        const next = new Set(prev);
        next.delete(inst.install_id);
        return next;
      });
    }
  }

  const activeParamsInst = instById(paramsState?.installId ?? null);
  const activeWorkbenchInst = isAdmin && selected ? selected : null;
  const dialogInst = isAdmin ? instById(cardDialog?.id ?? null) : null;
  const activeRebuildInst = isAdmin ? instById(rebuild?.id ?? null) : null;
  const activeUpgradeInst =
    cardDialog?.kind === 'rollback' ? dialogInst : instById(upgradeInstallId);
  const activeUninstallInst = instById(uninstallInstallId);
  const showFilters =
    showInstalledActions || groups.length > 2 || (group !== 'all' && groups.length > 1);
  function managePackage(id: string) {
    const matches = installed.filter((item) => item.package === id);
    if (isAdmin && matches.length === 1 && instancesReady)
      navigation.openInstance(matches[0], 'status');
    else showList('installed', 'all', id);
  }
  const filtering = !!query.trim() || group !== 'all';
  function emptyList() {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-14 text-center text-sm text-muted-foreground">
        {filtering ? (
          <>
            <span>{t('common.noResults')}</span>
            <Button variant="outline" onClick={() => showList(tab, 'all', '')}>
              {t('common.clearFilters')}
            </Button>
          </>
        ) : tab === 'installed' ? (
          <>
            <span>{t('apps.emptyInstalled')}</span>
            <Button variant="outline" onClick={() => showList('container', 'all', '')}>
              {t('apps.all')}
            </Button>
          </>
        ) : (
          <>
            <span>{t('common.empty')}</span>
            {isAdmin && (
              <Button variant="outline" onClick={() => showList('settings')}>
                {t('apps.settingsTab')}
              </Button>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-grid">
      <div className="min-w-0 space-y-3 border-b border-border pb-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <Tabs
            className="max-w-full shrink-0"
            value={tab}
            onValueChange={(value) => {
              if (value !== 'installed' && sortMode) cancelSortMode();
              showList(value as typeof tab, 'all');
            }}
          >
            <TabsList aria-label={t('nav.apps')}>
              <TabsTrigger value="container">
                {t('apps.all')}
                {loaded ? ` (${apps.length})` : ''}
              </TabsTrigger>
              <TabsTrigger value="installed">
                {t('apps.installed')}
                {instancesLoaded ? ` (${installed.length})` : ''}
              </TabsTrigger>
              <TabsTrigger value="settings">{t('apps.settingsTab')}</TabsTrigger>
            </TabsList>
          </Tabs>

          {tab !== 'settings' && (
            <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 max-sm:w-full">
              <form
                className="min-w-0 flex-1 basis-40 sm:w-56 sm:flex-none lg:w-64"
                role="search"
                onSubmit={(event) => {
                  event.preventDefault();
                  showList();
                }}
              >
                <SearchField
                  label={t('apps.searchPlaceholder')}
                  value={query}
                  disabled={sortActive}
                  onChange={setQuery}
                  className="w-full sm:w-full"
                />
              </form>

              {isAdmin && (
                <Button
                  variant="outline"
                  disabled={syncing || sortActive}
                  title={
                    syncing
                      ? t('apps.storeSettings.statusSyncing')
                      : storeSettings?.last_sync_message || t('apps.syncStore')
                  }
                  onClick={() => void handleSyncStore('remote')}
                >
                  {syncing ? <Spinner /> : <CloudDownload className="size-4 text-primary" />}
                  {t('apps.syncStore')}
                </Button>
              )}

              <RefreshButton
                compact
                loading={refreshing}
                disabled={sortActive}
                onClick={() => void handleRefresh()}
              />
            </div>
          )}
        </div>
        {tab !== 'settings' && showFilters && (
          <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2">
            {sortActive ? (
              <span className="text-sm text-muted-foreground">{t('apps.sortHint')}</span>
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {(groups.length > 2 || group !== 'all' || showInstalledActions) &&
                  groups.map((g) => (
                    <Button
                      key={g}
                      type="button"
                      variant="filter"
                      size="sm"
                      aria-pressed={group === g}
                      onClick={() => showList(tab, g)}
                    >
                      {g === 'all'
                        ? t('common.all')
                        : g === 'upgradable'
                          ? t('apps.upgradable')
                          : GROUP_LABEL_KEYS[g]
                            ? t(GROUP_LABEL_KEYS[g])
                            : g}
                    </Button>
                  ))}
              </div>
            )}

            {showInstalledActions && (
              <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
                {!sortActive && (
                  <Button variant="outline" size="sm" onClick={() => setUpdatesOpen('ignored')}>
                    <BellSlash />
                    {t('apps.ignoredUpdates')}
                    {ignoredCount > 0 && <Badge variant="secondary">{ignoredCount}</Badge>}
                  </Button>
                )}
                {!sortActive && updateCount > 0 && (
                  <Button variant="outline" size="sm" onClick={() => setUpdatesOpen('available')}>
                    <ArrowCircleUp className="size-4" />
                    {t('apps.updates')}
                    {updateCount > 0 && <Badge variant="secondary">{updateCount}</Badge>}
                  </Button>
                )}
                {sortActive ? (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={savingOrder}
                      onClick={cancelSortMode}
                    >
                      {t('apps.sortCancel')}
                    </Button>
                    <Button
                      size="sm"
                      disabled={savingOrder}
                      aria-busy={savingOrder || undefined}
                      onClick={() => void confirmSortOrder()}
                    >
                      {savingOrder && <Spinner />}
                      {t('apps.sortDone')}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canSort}
                    onClick={() => {
                      showList(tab, 'all', '');
                      enterSortMode();
                    }}
                  >
                    <GripVertical weight="regular" className="size-3.5" />
                    {t('apps.sortMode')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <LoadStatus
        ready={
          tab === 'settings' ? !!storeSettings : tab === 'installed' ? instancesLoaded : loaded
        }
        error={loadError}
        refreshing={refreshing}
        onRefresh={handleRefresh}
      />
      {navigation.missingInstance && (
        <Alert variant="warning">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {t('siteLink.instanceChanged')}
            <Button size="sm" variant="outline" onClick={() => showList('installed', 'all', '')}>
              {t('common.viewAll')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {instancesReady && multiple && (
        <div className="flex items-center gap-2 text-sm">
          <Badge variant="outline">{focus}</Badge>
          <Button size="sm" variant="link" onClick={() => showList('installed', 'all', '')}>
            {t('common.viewAll')}
          </Button>
        </div>
      )}

      {!isAdmin && (
        <Alert variant="warning" className="text-sm text-subtle-foreground">
          <AlertDescription>
            {t(installed.some((item) => item.can_operate) ? 'set.operatorHint' : 'apps.adminOnly')}
          </AlertDescription>
        </Alert>
      )}

      {tab === 'container' &&
        (!loaded ? null : filteredCatalog.length === 0 ? (
          emptyList()
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-grid">
            {filteredCatalog.map((app) => {
              const desc = pickLocalized(app.description, locale, app.id);
              const focused = app.id === focusedId;
              const groupLabel = GROUP_LABEL_KEYS[app.group]
                ? t(GROUP_LABEL_KEYS[app.group])
                : app.group;

              return (
                <Card
                  key={app.id}
                  ref={focused ? focusedCardRef : undefined}
                  className={cn(
                    'group/app flex min-w-0 flex-col justify-between p-card transition-[border-color,box-shadow] duration-150 hover:border-primary/40 hover:shadow-sm',
                    focused && 'border-primary ring-2 ring-primary/25',
                  )}
                >
                  <div>
                    <div className="flex min-w-0 items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setDetailId(app.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {app.has_logo ? (
                          <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/65 p-1.5 dark:bg-white/94">
                            <AppLogo
                              appId={app.id}
                              alt=""
                              className="size-full object-contain"
                              fallback={<Store className="size-7 text-primary" />}
                            />
                          </div>
                        ) : (
                          <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">
                            <Store className="size-7" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-title leading-snug font-semibold wrap-anywhere text-foreground">
                              {app.name}
                            </span>
                            {app.installed && (
                              <Badge variant="success">
                                {app.installed_count > 1
                                  ? t('apps.installedCount', { count: app.installed_count })
                                  : t('apps.installed')}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1 truncate text-sm text-muted-foreground">
                            <span className="tabular-nums">{packageVersionLabel(app, t)}</span>
                            <span className="mx-1.5 text-border-strong">·</span>
                            <span>{groupLabel}</span>
                          </div>
                        </div>
                      </button>
                    </div>
                    <p
                      className="mt-3 line-clamp-2 text-sm leading-relaxed text-subtle-foreground wrap-anywhere"
                      title={desc}
                    >
                      {desc}
                    </p>
                  </div>
                  <div className="mt-3.5 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t pt-2.5">
                    <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-1.5">
                      {app.installed && (
                        <Button size="sm" variant="outline" onClick={() => managePackage(app.id)}>
                          {t('apps.manage')}
                        </Button>
                      )}
                      {app.unavailable ? (
                        <Button size="sm" variant="outline" onClick={() => setDetailId(app.id)}>
                          {t('apps.requirements')}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant={app.installed ? 'outline' : 'default'}
                          disabled={!isAdmin}
                          title={!isAdmin ? t('apps.adminOnly') : undefined}
                          onClick={() => setInstallId(app.id)}
                        >
                          {app.installed && <Plus weight="bold" />}
                          {t(app.installed ? 'apps.installNew' : 'apps.install')}
                        </Button>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        ))}

      {tab === 'installed' &&
        (!instancesLoaded ? null : filteredInstalled.length === 0 ? (
          emptyList()
        ) : (
          <div className="@container">
            <div className="grid grid-cols-1 gap-grid @min-[62rem]:grid-cols-2">
              {filteredInstalled.map((inst, idx) => (
                <InstalledAppCard
                  key={inst.install_id}
                  now={now}
                  instance={inst}
                  hostLimits={hostLimits}
                  isAdmin={isAdmin}
                  sortMode={sortActive}
                  index={idx}
                  total={filteredInstalled.length}
                  busy={operating.has(inst.install_id)}
                  focused={inst.install_id === focusedId}
                  cardRef={inst.install_id === focusedId ? focusedCardRef : undefined}
                  onDragStart={() => setDragInstallId(inst.install_id)}
                  onDrop={() => dropSortItem(inst.install_id)}
                  onMove={(delta) => moveSortItem(idx, delta)}
                  onOpenDetail={() => setDetailId(inst.package)}
                  onOpenParams={() => setParamsState({ installId: inst.install_id, edit: true })}
                  onOpenInstance={(view) => navigation.openInstance(inst, view)}
                  onOpenUpgrade={() => setUpgradeInstallId(inst.install_id)}
                  onDialog={(kind) => setCardDialog({ id: inst.install_id, kind })}
                  onOpenUninstall={() => setUninstallInstallId(inst.install_id)}
                  onOpenTaskLog={(taskId) =>
                    setActiveTask({
                      id: taskId,
                      title: `${t('apps.taskLogTitle')} · ${inst.app_name}`,
                    })
                  }
                  onQuickOperate={(act) => void quickOperate(inst, act)}
                />
              ))}
            </div>
          </div>
        ))}

      {storeSettings && (
        <AppStoreSettings
          active={tab === 'settings'}
          settings={storeSettings}
          onChange={updateSettings}
          onSync={handleSyncStore}
          syncing={syncing}
        />
      )}

      <AppDetailDialog
        app={pkgById(detailId)}
        hostLimits={hostLimits}
        onClose={() => setDetailId(null)}
        onManage={managePackage}
        onInstall={(target) => setInstallId(target.id)}
      />

      <AppInstallDialog
        app={isAdmin ? (pkgById(installId) ?? navigation.install) : null}
        allApps={apps}
        installedInstances={installed}
        storeSettings={storeSettings}
        hostLimits={hostLimits}
        onClose={() => {
          setInstallId(null);
          if (focus) showList();
        }}
        onSwitchApp={(target) => setInstallId(target.id)}
        onTaskStarted={(id, title) => {
          void loadAll();
          setActiveTask({ id, title });
        }}
      />

      <AppWorkbench
        instances={installed}
        instance={activeWorkbenchInst}
        pkg={pkgById(activeWorkbenchInst?.package ?? null)}
        hostLimits={hostLimits}
        initialTab={navigation.initialTab}
        onClose={() => showList()}
        onUpdated={loadAll}
        onOpenParams={(inst) => {
          showList();
          setParamsState({ installId: inst.install_id });
        }}
        onOpenUpgrade={(inst) => {
          showList();
          setUpgradeInstallId(inst.install_id);
        }}
        onOpenUninstall={(inst) => {
          showList();
          setUninstallInstallId(inst.install_id);
        }}
      />

      <AppParamsDialog
        instance={activeParamsInst}
        installedInstances={installed}
        pkg={pkgById(activeParamsInst?.package ?? null)}
        hostLimits={hostLimits}
        initialEdit={paramsState?.edit}
        onClose={() => setParamsState(null)}
        onUpdated={loadAll}
        onTaskStarted={(id, title) => {
          void loadAll();
          setActiveTask({ id, title });
        }}
      />

      <DialogPresence>
        {dialogInst && cardDialog?.kind === 'terminal' && dialogInst.container_name && (
          <Suspense fallback={null}>
            <ContainerExecDialog
              name={dialogInst.container_name}
              target={dialogInst.container_name}
              onClose={() => setCardDialog(undefined)}
            />
          </Suspense>
        )}
      </DialogPresence>
      <DialogPresence>
        {dialogInst && (cardDialog?.kind === 'backup' || cardDialog?.kind === 'import') && (
          <AppBackupDialog
            instance={dialogInst}
            mode={cardDialog.kind}
            onClose={() => setCardDialog(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {activeRebuildInst && (
          <DeploymentRebuild
            key={activeRebuildInst.install_id}
            instance={activeRebuildInst}
            suggestedRelease={rebuild?.release}
            onClose={() => setRebuild(undefined)}
            onUpdated={loadAll}
            onSettings={() => {
              setRebuild(undefined);
              setParamsState({ installId: activeRebuildInst.install_id, edit: true });
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {updatesOpen && isAdmin && (
          <InstalledUpdates
            ignoredOnly={updatesOpen === 'ignored'}
            installed={installed}
            apps={apps}
            backupDefault={storeSettings?.upgrade_backup !== false}
            onClose={() => setUpdatesOpen(undefined)}
            onUpdated={loadAll}
            onReview={setUpgradeInstallId}
            onLog={(id, title) => setActiveTask({ id, title })}
          />
        )}
      </DialogPresence>
      <AppUpgradeDialog
        instance={activeUpgradeInst}
        rollback={cardDialog?.kind === 'rollback'}
        pkg={pkgById(activeUpgradeInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => {
          setUpgradeInstallId(null);
          if (cardDialog?.kind === 'rollback') setCardDialog(undefined);
        }}
        onTaskStarted={(id, title) => {
          void loadAll();
          setActiveTask({ id, title });
        }}
      />

      <AppUninstallDialog
        instance={activeUninstallInst}
        pkg={pkgById(activeUninstallInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => setUninstallInstallId(null)}
        onTaskStarted={(id, title) => {
          void loadAll();
          setActiveTask({ id, title });
        }}
      />

      <TaskLogDialog
        taskId={activeTask?.id ?? null}
        title={activeTask?.title}
        onClose={() => {
          setActiveTask(null);
          void loadAll();
        }}
        onCompleted={() => {
          void loadAll();
        }}
      />
    </div>
  );
}
