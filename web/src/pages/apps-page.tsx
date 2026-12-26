import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudArrowDown as CloudDownload,
  DotsSixVertical as GripVertical,
  Plus,
  ArrowsClockwise as RefreshCw,
  MagnifyingGlass as Search,
  Storefront as Store,
} from '@phosphor-icons/react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AppDetailDrawer } from '@/components/apps/app-detail-drawer';
import { AppInstallDrawer } from '@/components/apps/app-install-drawer';
import { AppManageDrawer } from '@/components/apps/app-manage-drawer';
import { AppParamsDrawer } from '@/components/apps/app-params-drawer';
import { AppStoreSettings } from '@/components/apps/app-store-settings';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDrawer } from '@/components/apps/app-upgrade-drawer';
import { InstalledAppCard } from '@/components/apps/installed-app-card';
import { NativeAppWorkbench } from '@/components/apps/native-app-workbench';
import { TaskLogDrawer } from '@/components/apps/task-log-drawer';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import {
  isContainerApp,
  isMultiInstallApp,
  pickLocalized,
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type AppsTab = 'native' | 'container' | 'installed' | 'settings';

const GROUP_LABEL_KEYS: Record<string, MessageKey> = {
  cert: 'apps.group.cert',
  container: 'apps.group.container',
  database: 'apps.group.database',
  runtime: 'apps.group.runtime',
  system: 'apps.group.system',
  web: 'apps.group.web',
};

const DEPLOY_KEYS: Record<string, MessageKey> = {
  standalone: 'apps.deploy.standalone',
  system: 'apps.deploy.system',
  container: 'apps.deploy.container',
};

const DEFAULT_STORE_SETTINGS: StoreSettings = {
  install_allow_port: false,
  upgrade_backup: true,
  upgrade_delete_image: false,
  uninstall_delete_backup: false,
  uninstall_delete_image: false,
  sync_repo_url: '',
  sync_branch: 'main',
  auto_sync_interval_hours: 6,
  last_sync_at: 0,
  last_sync_success_at: 0,
  last_sync_status: 'idle',
  last_sync_commit: '',
  last_sync_message: '',
  last_sync_trigger: '',
  consecutive_failures: 0,
  next_auto_sync_at: 0,
  catalog_path: '',
};

/**
 * Module-level stale-while-revalidate snapshot so navigating back to `/apps`
 * renders the exact counts, filter pills, and cards on Frame 0 with ZERO flash.
 */
const appsPageCache: {
  loaded: boolean;
  apps: AppPackage[];
  installed: InstalledAppInstance[];
  settings: StoreSettings;
  hostLimits: HostLimits | null;
} = {
  loaded: false,
  apps: [],
  installed: [],
  settings: DEFAULT_STORE_SETTINGS,
  hostLimits: null,
};

export function AppsPage() {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const [searchParams] = useSearchParams();
  const focusedCardRef = useRef<HTMLDivElement | null>(null);

  const [loaded, setLoaded] = useState(() => appsPageCache.loaded);
  const [apps, setApps] = useState<AppPackage[]>(() => appsPageCache.apps);
  const [installed, setInstalled] = useState<InstalledAppInstance[]>(() => appsPageCache.installed);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(() => appsPageCache.settings);
  const [hostLimits, setHostLimits] = useState<HostLimits | null>(() => appsPageCache.hostLimits);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const initialTabParam = searchParams.get('tab');
  const [tab, setTab] = useState<AppsTab>(() =>
    initialTabParam === 'installed' ||
    initialTabParam === 'container' ||
    initialTabParam === 'settings'
      ? initialTabParam
      : 'native',
  );
  const [group, setGroup] = useState('all');
  const [query, setQuery] = useState('');

  // Sort mode is strictly for the Installed tab ONLY (zero sort controls on catalog tabs).
  const [sortMode, setSortMode] = useState(false);
  const [sortDraft, setSortDraft] = useState<InstalledAppInstance[]>([]);
  const [dragInstallId, setDragInstallId] = useState<number | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);

  // Active Drawers / Dialogs (holding IDs so every drawer stays synced with live data)
  const [detailId, setDetailId] = useState<string | null>(null);
  const [installId, setInstallId] = useState<string | null>(null);
  const [paramsState, setParamsState] = useState<{ installId: number; edit?: boolean } | null>(
    null,
  );
  const [workbenchState, setWorkbenchState] = useState<{
    installId: number;
    tab?: 'status' | 'tune' | 'config' | 'extensions' | 'tools' | 'logs';
  } | null>(null);
  const [manageState, setManageState] = useState<{
    installId: number;
    tab?: 'status' | 'tools' | 'logs' | 'readme';
  } | null>(null);
  const [upgradeInstallId, setUpgradeInstallId] = useState<number | null>(null);
  const [uninstallInstallId, setUninstallInstallId] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<{ id: number; title: string } | null>(null);

  const [operatingId, setOperatingId] = useState<number | null>(null);
  const [openedFocusId, setOpenedFocusId] = useState<string | null>(null);

  const sortActive = tab === 'installed' && sortMode && isAdmin;

  const pkgById = useCallback(
    (id: string | null) => (id ? (apps.find((a) => a.id === id) ?? null) : null),
    [apps],
  );
  const instById = useCallback(
    (id: number | null) =>
      id != null ? (installed.find((i) => i.install_id === id) ?? null) : null,
    [installed],
  );

  const loadRevision = useRef(0);
  const loadAll = useCallback((quiet = false) => {
    const revision = ++loadRevision.current;
    return Promise.all([
      api.get<AppPackage[]>('/apps', quiet).catch((err: unknown) => {
        if (!quiet) toast.error(errorMessage(err));
        return [] as AppPackage[];
      }),
      api.get<InstalledAppInstance[]>('/apps/installed', quiet),
      api.get<StoreSettings>('/apps/settings', true).catch(() => null),
    ])
      .then(([pkgList, instList, settingsRes]) => {
        if (revision !== loadRevision.current) return;
        const nextApps = pkgList || [];
        const nextInst = instList || [];
        appsPageCache.loaded = true;
        appsPageCache.apps = nextApps;
        appsPageCache.installed = nextInst;
        if (settingsRes) appsPageCache.settings = settingsRes;
        setLoaded(true);
        setApps(nextApps);
        setInstalled(nextInst);
        if (settingsRes) setStoreSettings(settingsRes);
      })
      .catch((err: unknown) => {
        if (revision !== loadRevision.current) return;
        setLoaded(true);
        if (!quiet) toast.error(errorMessage(err));
      });
  }, []);

  useEffect(() => {
    void loadAll();
    api
      .get<HostLimits>('/apps/host-limits', true)
      .then((res) => {
        appsPageCache.hostLimits = res;
        setHostLimits(res);
      })
      .catch(() => {});
  }, [loadAll]);

  // Poll quietly while any package or instance has a running task.
  const hasRunningTask = useMemo(
    () =>
      apps.some((a) => Boolean(a.running_task_id)) ||
      installed.some((i) => Boolean(i.running_task_id)),
    [apps, installed],
  );
  useEffect(() => {
    if (!hasRunningTask && tab !== 'installed') return;
    const timer = window.setInterval(
      () => {
        if (!document.hidden) void loadAll(true);
      },
      hasRunningTask ? 3000 : 30000,
    );
    return () => window.clearInterval(timer);
  }, [hasRunningTask, loadAll, tab]);

  // Handle `/apps?focus=<id>` (from Dashboard quick apps or cross-page links)
  const focusParam = searchParams.get('focus');
  const focusedApp = focusParam ? apps.find((a) => a.id === focusParam) : undefined;
  const instanceParam = searchParams.get('instance');
  const selected = instanceParam
    ? installed.find((i) => String(i.install_id) === instanceParam && i.package === focusParam)
    : undefined;
  const focusedId = instanceParam ? selected?.package : focusedApp?.id;
  const focusKey = instanceParam ? focusParam + '@' + instanceParam : focusedId;
  if (focusedId && focusKey && openedFocusId !== focusKey) {
    setOpenedFocusId(focusKey);
    const existingInst = instanceParam ? selected : installed.find((i) => i.package === focusedId);
    if (existingInst) {
      setTab('installed');
      if (isAdmin) {
        if (existingInst.deep_manage) {
          setWorkbenchState({ installId: existingInst.install_id, tab: 'status' });
        } else {
          setManageState({ installId: existingInst.install_id, tab: 'status' });
        }
      }
    } else if (focusedApp && !instanceParam) {
      setTab(isContainerApp(focusedApp) ? 'container' : 'native');
      if (isAdmin) setInstallId(focusedApp.id);
    }
  }

  useEffect(() => {
    if (focusedId) focusedCardRef.current?.scrollIntoView({ block: 'center' });
  }, [focusedId]);

  const nativeApps = useMemo(() => apps.filter((a) => !isContainerApp(a)), [apps]);
  const containerApps = useMemo(() => apps.filter((a) => isContainerApp(a)), [apps]);

  const groups = useMemo(() => {
    const source =
      tab === 'installed' ? installed : tab === 'container' ? containerApps : nativeApps;
    const set = new Set<string>();
    for (const item of source) if (item.group) set.add(item.group);
    return ['all', ...Array.from(set).sort()];
  }, [tab, installed, containerApps, nativeApps]);

  const filteredCatalog = useMemo(() => {
    const source = tab === 'container' ? containerApps : nativeApps;
    const q = query.trim().toLowerCase();
    return source.filter((a) => {
      if (group !== 'all' && a.group !== group) return false;
      if (!q) return true;
      const desc = pickLocalized(a.description, locale, '');
      return (
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q)
      );
    });
  }, [tab, containerApps, nativeApps, group, query, locale]);

  const filteredInstalled = useMemo(() => {
    if (sortActive) return sortDraft;
    const q = query.trim().toLowerCase();
    return installed.filter((inst) => {
      if (group !== 'all' && inst.group !== group) return false;
      if (!q) return true;
      const desc = pickLocalized(inst.description, locale, '');
      return (
        inst.app_name.toLowerCase().includes(q) ||
        inst.package.toLowerCase().includes(q) ||
        inst.name.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q)
      );
    });
  }, [installed, sortActive, sortDraft, group, query, locale]);

  async function handleRefresh() {
    setRefreshing(true);
    await loadAll();
    setRefreshing(false);
  }

  async function handleSyncStore(
    mode: 'remote' | 'local' = 'remote',
    repoUrl?: string,
    branch?: string,
  ) {
    if (!isAdmin || syncing) return;
    setSyncing(true);
    try {
      const res = await api.post<{ id: number; status: string }>('/apps/sync', {
        mode,
        repo_url: repoUrl ?? '',
        branch: branch ?? '',
      });
      toast.success(t('apps.actionQueued'));
      setActiveTask({
        id: res.id,
        title: mode === 'local' ? t('apps.syncLocal') : t('apps.syncTaskTitle'),
      });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSyncing(false);
    }
  }

  function enterSortMode() {
    if (!isAdmin || installed.length === 0) return;
    setGroup('all');
    setQuery('');
    setSortDraft([...installed]);
    setSortMode(true);
  }

  function cancelSortMode() {
    setSortMode(false);
    setSortDraft([]);
    setDragInstallId(null);
  }

  async function confirmSortOrder() {
    if (!isAdmin || savingOrder) return;
    setSavingOrder(true);
    try {
      await api.put('/apps/installed/order', {
        items: sortDraft.map((item, idx) => ({
          install_id: item.install_id,
          position: idx + 1,
        })),
      });
      await loadAll();
      toast.success(t('common.save'));
      setSortMode(false);
      setSortDraft([]);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingOrder(false);
    }
  }

  function moveSortItem(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= sortDraft.length) return;
    const copy = [...sortDraft];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    setSortDraft(copy);
  }

  function dropSortItem(targetInstallId: number) {
    if (dragInstallId == null || dragInstallId === targetInstallId) return;
    const from = sortDraft.findIndex((i) => i.install_id === dragInstallId);
    const to = sortDraft.findIndex((i) => i.install_id === targetInstallId);
    if (from < 0 || to < 0) return;
    const copy = [...sortDraft];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setDragInstallId(null);
    setSortDraft(copy);
  }

  async function quickOperate(
    inst: InstalledAppInstance,
    action: 'start' | 'stop' | 'restart' | 'reload' | 'rebuild',
  ) {
    if (operatingId !== null || (!isAdmin && (!inst.can_operate || action === 'rebuild'))) return;
    const labelMap: Record<typeof action, MessageKey> = {
      start: 'apps.start',
      stop: 'apps.stop',
      restart: 'apps.restart',
      reload: 'apps.reload',
      rebuild: 'apps.rebuild',
    };
    const label = t(labelMap[action]);
    const displayName =
      inst.name && inst.name !== inst.package ? `${inst.app_name} (${inst.name})` : inst.app_name;

    if (action === 'stop' || action === 'restart' || action === 'rebuild') {
      const ok = await confirm({
        title: t('apps.confirmTitle', { action: label, app: displayName }),
        description: t('apps.confirmDestructive'),
        confirmText: label,
        destructive: action === 'stop',
      });
      if (!ok) return;
    }

    setOperatingId(inst.install_id);
    try {
      const res = await api.post<{ id: number; status: string }>(
        `/apps/installed/${inst.install_id}/operate`,
        { action },
      );
      toast.success(t('apps.actionQueued'));
      setActiveTask({ id: res.id, title: `${label} · ${displayName}` });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setOperatingId(null);
    }
  }

  const activeParamsInst = instById(paramsState?.installId ?? null);
  const activeWorkbenchInst = instById(workbenchState?.installId ?? null);
  const activeManageInst = instById(manageState?.installId ?? null);
  const activeUpgradeInst = instById(upgradeInstallId);
  const activeUninstallInst = instById(uninstallInstallId);

  return (
    <div className="space-y-5">
      {/* Flush macOS-style 4-Tab Toolbar (stable height across loads and tab switches) */}
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            value={tab}
            onValueChange={(value) => {
              const next = value as AppsTab;
              setTab(next);
              setGroup('all');
              if (next !== 'installed' && sortMode) cancelSortMode();
            }}
          >
            <TabsList>
              <TabsTrigger value="native">
                {t('apps.nativeTab')}
                {loaded ? ` (${nativeApps.length})` : ''}
              </TabsTrigger>
              <TabsTrigger value="container">
                {t('apps.containerTab')}
                {loaded ? ` (${containerApps.length})` : ''}
              </TabsTrigger>
              <TabsTrigger value="installed">
                {t('apps.installed')}
                {loaded ? ` (${installed.length})` : ''}
              </TabsTrigger>
              <TabsTrigger value="settings">{t('apps.settingsTab')}</TabsTrigger>
            </TabsList>
          </Tabs>

          {tab !== 'settings' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-[200px] lg:w-[230px]">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  disabled={sortActive}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('apps.searchPlaceholder')}
                  className="pl-8"
                />
              </div>

              {isAdmin && (
                <Button
                  variant="outline"
                  disabled={syncing || sortActive}
                  title={storeSettings.last_sync_message || t('apps.syncStore')}
                  onClick={() => void handleSyncStore('remote')}
                >
                  {syncing ? <Spinner /> : <CloudDownload className="size-4 text-primary" />}
                  {t('apps.syncStore')}
                </Button>
              )}

              <Button
                variant="outline"
                size="icon"
                disabled={refreshing || sortActive}
                title={t('apps.refresh')}
                aria-label={t('apps.refresh')}
                onClick={() => void handleRefresh()}
              >
                {refreshing ? <Spinner /> : <RefreshCw weight="regular" className="size-4" />}
              </Button>
            </div>
          )}
        </div>

        {/* Row 2: Always reserved height on non-settings tabs to prevent layout flash */}
        {tab !== 'settings' && (
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
            {sortActive ? (
              <span className="text-[13px] text-muted-foreground">{t('apps.sortHint')}</span>
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                {groups.length > 2 &&
                  groups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setGroup(g)}
                      className={cn(
                        'cursor-pointer rounded-[6px] px-3 py-1 text-[13px] font-medium transition-colors',
                        group === g
                          ? 'bg-primary text-primary-foreground'
                          : 'text-subtle-foreground hover:bg-muted hover:text-foreground',
                      )}
                    >
                      {g === 'all'
                        ? t('apps.all')
                        : GROUP_LABEL_KEYS[g]
                          ? t(GROUP_LABEL_KEYS[g])
                          : g}
                    </button>
                  ))}
              </div>
            )}

            {/* Sort Mode ONLY appears on the Installed tab */}
            {tab === 'installed' && installed.length > 1 && isAdmin && (
              <div className="ml-auto flex shrink-0 items-center gap-2">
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
                  <Button variant="outline" size="sm" onClick={enterSortMode}>
                    <GripVertical weight="regular" className="size-3.5" />
                    {t('apps.sortMode')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {loaded && instanceParam && !selected && (
        <Alert variant="warning">
          <AlertDescription>{t('siteLink.instanceChanged')}</AlertDescription>
        </Alert>
      )}

      {!isAdmin && (
        <Alert variant="warning" className="text-[13px] text-subtle-foreground">
          <AlertDescription>
            {t(installed.some((item) => item.can_operate) ? 'set.operatorHint' : 'apps.adminOnly')}
          </AlertDescription>
        </Alert>
      )}

      {/* TAB 1 & 2: NATIVE & RUNTIMES / CONTAINER APPS CATALOG (ZERO sort mode!) */}
      {(tab === 'native' || tab === 'container') &&
        (!loaded ? null : filteredCatalog.length === 0 ? (
          <div className="rounded-[10px] border border-dashed py-14 text-center text-sm text-muted-foreground">
            {t('common.empty')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {filteredCatalog.map((app) => {
              const desc = pickLocalized(app.description, locale, app.id);
              const focused = app.id === focusedId;
              const multi = isMultiInstallApp(app);
              const groupLabel = GROUP_LABEL_KEYS[app.group]
                ? t(GROUP_LABEL_KEYS[app.group])
                : app.group;
              const deployLabel = DEPLOY_KEYS[app.deployment]
                ? t(DEPLOY_KEYS[app.deployment])
                : app.deployment;

              return (
                <Card
                  key={app.id}
                  ref={focused ? focusedCardRef : undefined}
                  className={cn(
                    'group/app flex flex-col justify-between p-4 transition-[border-color,background-color,box-shadow] duration-150 hover:border-primary/50 hover:bg-muted/35 hover:ring-2 hover:ring-primary/10 dark:hover:border-primary/55 dark:hover:bg-accent/50 dark:hover:ring-primary/15',
                    focused && 'border-primary ring-2 ring-primary/25',
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setDetailId(app.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-left"
                      >
                        {app.has_logo ? (
                          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-[14px] bg-muted/65 p-1.5 dark:bg-white/94">
                            <img
                              src={apiUrl(`/apps/${app.id}/logo?v=2`)}
                              alt={app.name}
                              loading="lazy"
                              className="size-full object-contain"
                            />
                          </div>
                        ) : (
                          <div className="flex size-16 shrink-0 items-center justify-center rounded-[14px] bg-muted text-primary">
                            <Store className="size-7" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[16px] leading-snug font-semibold tracking-tight text-foreground transition-colors group-hover/app:text-primary">
                              {app.name}
                            </span>
                            {app.installed && (
                              <Badge variant="success">
                                {multi && app.installed_count > 1
                                  ? t('apps.installedCount', { count: app.installed_count })
                                  : t('apps.installed')}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1 truncate text-[13px] text-muted-foreground">
                            <span className="font-mono tabular-nums">
                              {app.installed && !app.actual
                                ? t('apps.unknownVersion')
                                : `v${app.actual || app.version}`}
                            </span>
                            <span className="mx-1.5 text-border-strong">·</span>
                            <span>{groupLabel}</span>
                          </div>
                        </div>
                      </button>

                      {/* Primary Action Button (Store catalog is install-only; manage in Installed tab) */}
                      <div className="flex shrink-0 items-center">
                        {app.installed && !multi ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex">
                                <button
                                  type="button"
                                  disabled
                                  className="h-8 shrink-0 cursor-not-allowed rounded-full border border-border/80 bg-muted/65 px-4 text-[13px] font-medium text-muted-foreground/75"
                                >
                                  {t('apps.installed')}
                                </button>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent side="top">
                              {t('apps.singleInstanceInstalledHint')}
                            </TooltipContent>
                          </Tooltip>
                        ) : app.installed && multi ? (
                          <button
                            type="button"
                            disabled={!isAdmin}
                            title={!isAdmin ? t('apps.adminOnly') : undefined}
                            onClick={() => setInstallId(app.id)}
                            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border bg-card px-3.5 text-[13px] font-medium text-foreground transition-colors group-hover/app:border-foreground/30 hover:!border-primary hover:!bg-primary hover:!text-primary-foreground disabled:pointer-events-none disabled:opacity-50"
                          >
                            <Plus weight="bold" className="size-3.5" />
                            {t('apps.installNew')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!isAdmin}
                            title={!isAdmin ? t('apps.adminOnly') : undefined}
                            onClick={() => setInstallId(app.id)}
                            className="h-8 shrink-0 cursor-pointer rounded-full border border-border bg-card px-4 text-[13px] font-medium text-foreground transition-colors group-hover/app:border-foreground/30 hover:!border-primary hover:!bg-primary hover:!text-primary-foreground disabled:pointer-events-none disabled:opacity-50"
                          >
                            {t('apps.install')}
                          </button>
                        )}
                      </div>
                    </div>

                    <p
                      onClick={() => setDetailId(app.id)}
                      className="mt-3.5 line-clamp-2 min-h-[42px] cursor-pointer text-sm leading-relaxed text-subtle-foreground"
                    >
                      {desc}
                    </p>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-[13px] text-muted-foreground">
                    <span>{deployLabel}</span>
                    {app.alternatives && app.alternatives.length > 0 && (
                      <span>
                        +{app.alternatives.length} {t('apps.deploymentMode')}
                      </span>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        ))}

      {/* TAB 3: INSTALLED INSTANCES (Multi-instance cards + ONLY tab with Sort Mode) */}
      {tab === 'installed' &&
        (!loaded ? null : filteredInstalled.length === 0 ? (
          <div className="rounded-[10px] border border-dashed py-14 text-center text-sm text-muted-foreground">
            {installed.length === 0 ? t('apps.emptyInstalled') : t('common.empty')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {filteredInstalled.map((inst, idx) => (
              <InstalledAppCard
                key={inst.install_id}
                instance={inst}
                hostLimits={hostLimits}
                isAdmin={isAdmin}
                sortMode={sortActive}
                index={idx}
                total={filteredInstalled.length}
                busy={operatingId === inst.install_id}
                focused={
                  instanceParam
                    ? inst.install_id === selected?.install_id
                    : inst.package === focusedId
                }
                cardRef={
                  (
                    instanceParam
                      ? inst.install_id === selected?.install_id
                      : inst.package === focusedId
                  )
                    ? focusedCardRef
                    : undefined
                }
                onDragStart={() => setDragInstallId(inst.install_id)}
                onDrop={() => dropSortItem(inst.install_id)}
                onMove={(delta) => moveSortItem(idx, delta)}
                onOpenDetail={() => setDetailId(inst.package)}
                onOpenParams={() => setParamsState({ installId: inst.install_id, edit: false })}
                onOpenWorkbench={(initialTab) =>
                  setWorkbenchState({ installId: inst.install_id, tab: initialTab })
                }
                onOpenManage={(initialTab) =>
                  setManageState({ installId: inst.install_id, tab: initialTab })
                }
                onOpenUpgrade={() => setUpgradeInstallId(inst.install_id)}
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
        ))}

      {/* TAB 4: STORE SETTINGS (GitHub Sync Repo + App Store Default Behaviors) */}
      {tab === 'settings' && (
        <AppStoreSettings
          settings={storeSettings}
          onChange={(next) => {
            appsPageCache.settings = next;
            setStoreSettings(next);
          }}
          onSync={handleSyncStore}
          syncing={syncing}
        />
      )}

      {/* Drawers & Dialogs */}
      <AppDetailDrawer
        app={pkgById(detailId)}
        rootDir={hostLimits?.root_dir}
        onClose={() => setDetailId(null)}
        onInstall={(target) => setInstallId(target.id)}
      />

      <AppInstallDrawer
        app={pkgById(installId)}
        allApps={apps}
        installedInstances={installed}
        storeSettings={storeSettings}
        hostLimits={hostLimits}
        onClose={() => setInstallId(null)}
        onSwitchApp={(target) => setInstallId(target.id)}
        onTaskStarted={(id, title) => {
          void loadAll();
          setActiveTask({ id, title });
        }}
      />

      <NativeAppWorkbench
        instances={installed}
        instance={activeWorkbenchInst}
        pkg={pkgById(activeWorkbenchInst?.package ?? null)}
        hostLimits={hostLimits}
        initialTab={workbenchState?.tab}
        onClose={() => setWorkbenchState(null)}
        onUpdated={loadAll}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppParamsDrawer
        instance={activeParamsInst}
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

      <AppManageDrawer
        instance={activeManageInst}
        pkg={pkgById(activeManageInst?.package ?? null)}
        hostLimits={hostLimits}
        initialTab={manageState?.tab}
        onClose={() => setManageState(null)}
        onUpdated={loadAll}
        onOpenParams={(inst) => setParamsState({ installId: inst.install_id, edit: false })}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppUpgradeDrawer
        instance={activeUpgradeInst}
        pkg={pkgById(activeUpgradeInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => setUpgradeInstallId(null)}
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

      <TaskLogDrawer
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
