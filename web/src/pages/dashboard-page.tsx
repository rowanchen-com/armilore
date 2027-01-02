import { DialogPresence } from '@/components/ui/dialog';
import { taskAction, taskTarget } from '@/lib/tasks/actions';
import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import {
  BellRinging,
  CaretRight as ChevronRight,
  ClockClockwise as Clock,
  Cube,
  Database,
  Eye,
  EyeSlash as EyeOff,
  FloppyDisk as Save,
  GlobeHemisphereEast as Globe,
  HardDrives,
  Storefront as Store,
  WarningCircle,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { HostStatusCard } from '@/components/dashboard/host-status-card';
import { QuickAppsCard } from '@/components/dashboard/quick-apps-card';
import { RealtimeChartCard } from '@/components/dashboard/realtime-chart-card';
import { presets, type ChartTab, type Range } from '@/lib/monitor/metrics';
import type { OverviewData } from '@/components/dashboard/types';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { StatusBadge } from '@/components/common/status-badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTheme } from '@/hooks/use-theme';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp, formatUptime } from '@/lib/format';
import { getCachedResponse } from '@/lib/query-cache';
import { preloadRoute } from '@/lib/route-preload';

type Metrics = Pick<OverviewData, 'open_alerts' | 'range' | 'snapshot' | 'history'> & {
  incremental: boolean;
};

const TaskLogDialog = lazy(async () => ({
  default: (await import('@/components/tasks/task-log-dialog')).TaskLogDialog,
}));

export function DashboardPage() {
  const { t } = useI18n();
  const { dark } = useTheme();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();

  const initialOverview = getCachedResponse<OverviewData>('/overview?range=15m');
  const [data, setData] = useState<OverviewData | null>(() => initialOverview ?? null);
  const [range, setRange] = useState<Range>('15m');
  const [chartTab, setChartTab] = useState<ChartTab>('cpuMem');
  const [selectedTask, setSelectedTask] = useState<{ id: number; title: string } | null>(null);
  const [hideIp, setHideIp] = useState(false);
  const [sideTab, setSideTab] = useState<'tasks' | 'memo'>(isAdmin ? 'tasks' : 'memo');
  const [memo, setMemo] = useState(() => initialOverview?.memo ?? '');
  const [memoChanged, setMemoChanged] = useState(false);
  const memoDirty = useRef(false);
  const memoRevision = useRef(0);
  const cursor = useRef<{ range: Range; updatedAt: number; since?: number } | null>(null);

  const loadOverview = useCallback(
    async (
      read: PollFetcher,
      _signal: AbortSignal,
      _background: boolean,
      trigger: 'load' | 'poll',
    ) => {
      const previous = cursor.current;
      const url = `/overview?range=${range}`;
      const fullInterval = range === '15m' || range === '1h' ? 30000 : 60000;
      // Initial hydration, revalidation and explicit refresh include tasks,
      // quick apps and memo. Only timed samples can use a metrics delta.
      if (
        trigger === 'poll' &&
        previous?.range === range &&
        previous.since !== undefined &&
        performance.now() - previous.updatedAt < fullInterval
      ) {
        const res = await read<Metrics>(`${url}&metrics_only=true&since=${previous.since}`, null);
        if (cursor.current !== previous) return;
        const newest = res.history.at(-1)?.time ?? previous.since;
        const minutes = presets.find(([, key]) => key === range)![0];
        cursor.current = { ...previous, since: newest };
        setData((old) => {
          if (old?.range !== range) return old;
          const history = res.incremental
            ? res.history.length
              ? old.history
                  .filter((sample) => sample.time >= newest - minutes * 60)
                  .concat(res.history)
              : old.history
            : res.history;
          return {
            ...old,
            open_alerts: res.open_alerts,
            snapshot: res.snapshot,
            history,
          };
        });
        return;
      }
      const revision = memoRevision.current;
      const res = await read<OverviewData>(url);
      if (cursor.current !== previous) return;
      cursor.current = { range, updatedAt: performance.now(), since: res.history.at(-1)?.time };
      setData(res);
      if (!memoDirty.current && memoRevision.current === revision) setMemo(res.memo);
    },
    [range],
  );
  const { loadError, refresh } = usePolling(loadOverview, {
    trackProgress: true,
    delayMs: 0,
    pollMs: 5000,
  });
  const refreshOverview = useCallback(() => {
    cursor.current = null;
    refresh();
  }, [refresh]);

  async function handleSaveMemo() {
    if (!isAdmin) return;
    try {
      const revision = memoRevision.current;
      await api.put('/dashboard/memo', { memo });
      if (memoRevision.current === revision) {
        memoRevision.current += 1;
        memoDirty.current = false;
        setMemoChanged(false);
      }
      toast.success(t('common.memoSaved'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const snap = data?.snapshot;
  const latestSample = data?.history?.[data.history.length - 1];
  const cpuPct = latestSample?.cpu;
  const memPct = snap?.memory.used_percent;
  const loadPct = snap ? (snap.load.load1 / Math.max(1, snap.cpu.cores)) * 100 : undefined;
  const openAlerts = data?.open_alerts ?? 0;

  const kpis = [
    {
      label: t('dash.installedApps'),
      value: data?.summary.installed_apps ?? '—',
      icon: Store,
      path: '/apps?tab=installed',
      adminOnly: false,
    },
    {
      label: t('dash.websites'),
      value: data?.summary.websites ?? '—',
      icon: Globe,
      path: '/websites',
      adminOnly: false,
    },
    {
      label: t('dash.databases'),
      value: data?.summary.databases ?? '—',
      icon: Database,
      path: '/databases',
      adminOnly: true,
    },
    {
      label: t('dash.containers'),
      value: data?.summary.containers ?? '—',
      icon: Cube,
      path: '/containers',
      adminOnly: true,
    },
    {
      label: t('dash.schedules'),
      value: data?.summary.schedules ?? '—',
      icon: Clock,
      path: '/schedules',
      adminOnly: true,
    },
  ].filter((kpi) => isAdmin || !kpi.adminOnly);

  const retry = loadError && (
    <div
      className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4 text-sm"
      role="alert"
    >
      <WarningCircle className="size-5 shrink-0 text-destructive" />
      <span className="min-w-0 flex-1 break-words text-destructive">{loadError}</span>
      <Button size="sm" variant="outline" onClick={refreshOverview}>
        {t('common.refresh')}
      </Button>
    </div>
  );
  if (!data && retry) return retry;

  const osText = snap ? `${snap.host.platform} ${snap.host.platform_version}`.trim() : '';
  const hostIps = snap?.host.ips ?? [];
  const hostIp = hostIps[0];
  const activeSideTab = isAdmin ? sideTab : 'memo';

  return (
    <div className="overview space-y-3.5 tabular-nums" aria-busy={!data}>
      <section
        aria-label={t('dash.systemInfo')}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
          <h2 className="min-w-0">
            <Tooltip>
              <TooltipTrigger className="flex max-w-full cursor-help items-center gap-2 rounded-md text-sm font-semibold text-foreground">
                <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted">
                  <HardDrives className="size-4" />
                </span>
                <span className="max-w-[min(60vw,18rem)] truncate">
                  {snap?.host.hostname || '—'}
                </span>
              </TooltipTrigger>
              {snap && (
                <TooltipContent align="start" className="max-w-xs space-y-1 py-2 wrap-anywhere">
                  <div>{snap.host.hostname}</div>
                  <div>
                    {t('dash.kernel')} {snap.host.kernel_version} {snap.host.kernel_arch}
                  </div>
                  <div>
                    {t('dash.procs')} {snap.host.procs}
                  </div>
                </TooltipContent>
              )}
            </Tooltip>
          </h2>
          {osText && (
            <Badge variant="secondary" className="max-w-full" title={osText}>
              <span className="truncate">{osText}</span>
            </Badge>
          )}
          {hostIp && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              <span className="sr-only">{t('dash.ip')}</span>
              {!hideIp && hostIps.length > 1 ? (
                <Tooltip>
                  <TooltipTrigger className="max-w-56 cursor-help truncate font-mono">
                    {hostIp}
                  </TooltipTrigger>
                  <TooltipContent
                    align="start"
                    className="max-h-[50vh] max-w-[min(90vw,26rem)] space-y-1 overflow-y-auto py-2 font-mono wrap-anywhere"
                  >
                    {hostIps.map((ip) => (
                      <div key={ip}>{ip}</div>
                    ))}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <span className="max-w-56 truncate font-mono" title={hideIp ? undefined : hostIp}>
                  {hideIp ? '•••.•••.•••.•••' : hostIp}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setHideIp((v) => !v)}
                aria-label={t('dash.toggleIp')}
                aria-pressed={hideIp}
                title={t('dash.toggleIp')}
              >
                {hideIp ? <EyeOff /> : <Eye />}
              </Button>
              <CopyButton variant="ghost" size="icon-xs" text={hostIp} />
            </span>
          )}
          <span>
            {t('dash.uptime')} {snap ? formatUptime(snap.host.uptime, t, 2) : '—'}
          </span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
          {openAlerts > 0 && (
            <Badge asChild variant="destructive" className="cursor-pointer hover:bg-destructive/20">
              <button
                type="button"
                onClick={() => navigate('/monitor?tab=alerts&status=open')}
                aria-label={t('mon.openCount', { n: openAlerts })}
                title={t('mon.openCount', { n: openAlerts })}
              >
                <BellRinging aria-hidden />
                <span>{openAlerts}</span>
              </button>
            </Badge>
          )}
          <button
            type="button"
            onMouseEnter={() => preloadRoute('/monitor')}
            onClick={() => navigate('/monitor')}
            className="overview-action"
          >
            <span>{t('nav.monitor')}</span>
            <ChevronRight weight="bold" className="size-3.5" />
          </button>
          <button
            type="button"
            onMouseEnter={() => preloadRoute('/system')}
            onClick={() => navigate('/system')}
            className="overview-action"
          >
            <span>{t('nav.system')}</span>
            <ChevronRight weight="bold" className="size-3.5" />
          </button>
        </div>
      </section>

      <div
        className={
          isAdmin
            ? 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5'
            : 'grid grid-cols-2 gap-3'
        }
      >
        {kpis.map(({ path, icon: Icon, label, value }) => (
          <Card key={path} className="min-w-0 hover:border-[var(--link)]/40">
            <button
              type="button"
              onMouseEnter={() => preloadRoute(path)}
              onClick={() => navigate(path)}
              title={label}
              className="overview-kpi group flex w-full cursor-pointer flex-col gap-1.5 rounded-[inherit] px-card py-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="flex w-full items-center gap-2 text-sm font-medium text-subtle-foreground">
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-[var(--link)]/10 group-hover:text-[var(--link)]">
                  <Icon className="size-4" />
                </span>
                <span className="truncate">{label}</span>
              </span>
              <span className="flex w-full items-center justify-between gap-2">
                <strong className="text-2xl font-semibold text-foreground tabular-nums">
                  {value}
                </strong>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/55 transition-colors group-hover:text-[var(--link)]" />
              </span>
            </button>
          </Card>
        ))}
      </div>

      <HostStatusCard
        snap={snap}
        cpuPct={cpuPct}
        memPct={memPct}
        loadPct={loadPct}
        dark={dark}
        onSelect={setChartTab}
      />

      {/* The plot must not resize when the neighboring content changes. */}
      <div className="overview-panels grid grid-cols-1 items-start gap-3.5 xl:grid-cols-12">
        <div className="flex min-w-0 flex-col xl:col-span-8">
          <RealtimeChartCard
            error={retry}
            history={
              data?.range === range
                ? data.history
                : getCachedResponse<OverviewData>('/overview?range=' + range)?.history
            }
            snap={snap}
            cpuPct={cpuPct}
            memPct={memPct}
            range={range}
            onRangeChange={setRange}
            dark={dark}
            chartTab={chartTab}
            onTabChange={setChartTab}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-3.5 xl:col-span-4">
          <QuickAppsCard
            apps={data?.quick_apps ?? []}
            installedCount={data?.summary.installed_apps ?? 0}
            isAdmin={isAdmin}
            loading={!data}
            onRefresh={refreshOverview}
          />

          <Card className="flex min-w-0 flex-1 flex-col">
            <CardHeader className="pb-2.5">
              {isAdmin ? (
                <Tabs
                  value={activeSideTab}
                  onValueChange={(v) => setSideTab(v as 'tasks' | 'memo')}
                >
                  <TabsList className="h-8">
                    <TabsTrigger value="tasks" className="px-2.5 text-xs">
                      {t('dash.recentTasks')}
                    </TabsTrigger>
                    <TabsTrigger value="memo" className="px-2.5 text-xs">
                      {t('dash.memo')}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              ) : (
                <CardTitle>{t('dash.memo')}</CardTitle>
              )}
              {isAdmin && (
                // Both actions size the same grid cell so longer translations wrap identically.
                <div className="ml-auto grid items-center justify-items-end [&>*]:col-start-1 [&>*]:row-start-1">
                  <button
                    type="button"
                    onMouseEnter={() => preloadRoute('/tasks')}
                    onClick={() => navigate('/tasks')}
                    className={
                      activeSideTab === 'tasks' ? 'overview-action' : 'overview-action invisible'
                    }
                  >
                    {t('common.viewAll')} <ChevronRight weight="bold" className="size-3.5" />
                  </button>
                  <AsyncButton
                    size="sm"
                    className={activeSideTab === 'memo' ? undefined : 'invisible'}
                    disabled={!memoChanged}
                    onClick={handleSaveMemo}
                  >
                    <Save />
                    {t('common.save')}
                  </AsyncButton>
                </div>
              )}
            </CardHeader>
            {/* Reserve five task rows in both tabs, including during loading. */}
            <CardContent className="flex min-h-[calc(12rem+var(--card-padding))] flex-1 flex-col pt-0">
              {activeSideTab === 'tasks' && isAdmin ? (
                data?.recent_tasks.length ? (
                  <ol className="@container divide-y divide-border/70">
                    {data.recent_tasks.slice(0, 5).map((task) => {
                      const timestamp = formatTimestamp(task.created_at);
                      const action = taskAction(task.action, t);
                      const title =
                        task.package === 'appstore'
                          ? action
                          : [action, taskTarget(task, t)].filter(Boolean).join(' ');
                      return (
                        <li
                          key={task.id}
                          className="flex min-w-0 items-center py-0.5 first:pt-0 last:pb-0"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedTask({ id: task.id, title })}
                            className="-mx-2 flex min-h-8.5 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 text-left transition-colors hover:bg-muted/60"
                          >
                            <time
                              className="shrink-0 font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                              title={timestamp}
                              aria-label={timestamp}
                            >
                              <span className="hidden @min-[20rem]:inline">
                                {timestamp.slice(5, 11)}
                              </span>
                              {timestamp.slice(11, 16)}
                            </time>
                            <span
                              className="min-w-0 flex-1 truncate text-xs text-foreground"
                              title={title}
                            >
                              {title}
                            </span>
                            <StatusBadge status={task.status} />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="my-auto py-6 text-center text-xs text-muted-foreground">
                    {t(data ? 'common.empty' : 'common.loading')}
                  </p>
                )
              ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-2">
                  {!isAdmin && (
                    <Alert variant="warning" className="text-xs text-subtle-foreground">
                      <AlertDescription>{t('dash.memoReadOnly')}</AlertDescription>
                    </Alert>
                  )}
                  <Textarea
                    value={memo}
                    readOnly={!isAdmin}
                    onChange={(e) => {
                      if (isAdmin) {
                        setMemo(e.target.value);
                        memoDirty.current = true;
                        setMemoChanged(true);
                        memoRevision.current += 1;
                      }
                    }}
                    onKeyDown={(e) => {
                      if (
                        isAdmin &&
                        memoChanged &&
                        (e.ctrlKey || e.metaKey) &&
                        e.key.toLowerCase() === 's'
                      ) {
                        e.preventDefault();
                        void handleSaveMemo();
                      }
                    }}
                    placeholder={t('dash.memoPlaceholder')}
                    className="min-h-0 flex-1 resize-none text-sm"
                  />
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <DialogPresence>
        {isAdmin && selectedTask && (
          <Suspense fallback={null}>
            <TaskLogDialog
              taskId={selectedTask.id}
              title={selectedTask.title}
              onClose={() => setSelectedTask(null)}
              onCompleted={refreshOverview}
            />
          </Suspense>
        )}
      </DialogPresence>
    </div>
  );
}
