import { taskAction, taskTarget } from '@/lib/tasks/actions';
import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import {
  CaretRight as ChevronRight,
  ClockClockwise as Clock,
  Database,
  HardDrives,
  GlobeHemisphereEast as Globe,
  Storefront as Store,
  WarningCircle,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { DockerIcon } from '@/components/containers/docker-icon';
import { HostStatusCard } from '@/components/dashboard/host-status-card';
import { QuickAppsCard } from '@/components/dashboard/quick-apps-card';
import { RealtimeChartCard } from '@/components/dashboard/realtime-chart-card';
import { SystemInfoCard } from '@/components/dashboard/system-info-card';
import { presets, type ChartTab, type Range } from '@/lib/monitor/metrics';
import type { OverviewData } from '@/components/dashboard/types';
import { StatusBadge } from '@/components/common/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTheme } from '@/hooks/use-theme';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp, formatUptime } from '@/lib/format';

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

  const [data, setData] = useState<OverviewData | null>(null);
  const [range, setRange] = useState<Range>('15m');
  const [chartTab, setChartTab] = useState<ChartTab>('cpuMem');
  const [selectedTask, setSelectedTask] = useState<{ id: number; title: string } | null>(null);
  const [memo, setMemo] = useState('');
  const [memoChanged, setMemoChanged] = useState(false);
  const memoDirty = useRef(false);
  const memoRevision = useRef(0);
  const cursor = useRef<{ range: Range; updatedAt: number; since?: number } | null>(null);
  const loadOverview = useCallback(
    async (read: PollFetcher) => {
      const previous = cursor.current;
      const url = `/overview?range=${range}`;
      const fullInterval = range === '15m' || range === '1h' ? 30000 : 60000;
      if (
        previous?.range === range &&
        previous.since !== undefined &&
        performance.now() - previous.updatedAt < fullInterval
      ) {
        const res = await read<Metrics>(`${url}&metrics_only=true&since=${previous.since}`);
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
  const { loadError, refresh } = usePolling(loadOverview, { delayMs: 0, pollMs: 5000 });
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
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const snap = data?.snapshot;
  const latestSample = data?.history?.[data.history.length - 1];
  const cpuPct = latestSample?.cpu;
  const memPct = snap?.memory.used_percent;
  const loadPct = snap ? (snap.load.load1 / Math.max(1, snap.cpu.cores)) * 100 : undefined;
  const uptimeLabel = snap ? formatUptime(snap.host.uptime, t) : '—';

  const kpis = [
    {
      label: t('dash.installedApps'),
      value: data?.summary.installed_apps ?? '—',
      icon: Store,
      path: '/apps',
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
      icon: DockerIcon,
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
  const osLabel = snap
    ? [snap.host.platform, snap.host.platform_version, snap.host.kernel_arch]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="overview space-y-grid tabular-nums" aria-busy={!data}>
      {/* Band 1: Host Identity & Asset Overview KPIs */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 px-card py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <HardDrives className="size-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-title font-semibold text-foreground" title={snap?.host.hostname}>
                  {snap?.host.hostname || '—'}
                </h2>
                {osLabel && (
                  <span className="hidden rounded-md border border-border/80 bg-muted/45 px-2 py-0.5 text-xs text-muted-foreground sm:inline-block">
                    {osLabel}
                  </span>
                )}
              </div>
              <p
                className="mt-0.5 truncate text-xs text-muted-foreground"
                title={`${t('dash.uptime')} ${uptimeLabel}`}
              >
                {t('dash.uptime')} {snap ? formatUptime(snap.host.uptime, t, 2) : '—'}
              </p>
            </div>
          </div>
          <button type="button" onClick={() => navigate('/system')} className="overview-action">
            <span>{t('nav.system')}</span>
            <ChevronRight weight="bold" className="size-3" />
          </button>
        </div>
        <div
          className={
            kpis.length >= 5
              ? 'grid grid-cols-2 divide-border/70 sm:grid-cols-3 lg:grid-cols-5 lg:divide-x'
              : 'grid grid-cols-2 divide-x divide-border/70'
          }
        >
          {kpis.map(({ path, icon: Icon, label, value }) => (
            <button
              key={path}
              type="button"
              onClick={() => navigate(path)}
              title={label}
              className="group flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 border-b border-border/70 px-card py-4 text-left transition-colors hover:bg-muted/45 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:border-b-0"
            >
              <div className="flex w-full min-w-0 items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-subtle-foreground transition-colors group-hover:text-foreground">
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/80 text-subtle-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                    <Icon className="size-4" />
                  </span>
                  <span className="truncate">{label}</span>
                </span>
                <ChevronRight
                  weight="bold"
                  className="size-3.5 shrink-0 text-muted-foreground/50 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:text-primary group-hover:opacity-100"
                />
              </div>
              <strong className="text-kpi font-semibold tracking-tight text-foreground">
                {value}
              </strong>
            </button>
          ))}
        </div>
      </Card>

      {/* Band 2: Full-Width Live Resource Status */}
      <HostStatusCard
        openAlerts={data?.open_alerts ?? 0}
        snap={snap}
        cpuPct={cpuPct}
        memPct={memPct}
        loadPct={loadPct}
        dark={dark}
        onSelect={setChartTab}
      />

      {/* Band 3: Realtime Telemetry Chart + System Info / Memo */}
      <div className="grid grid-cols-1 items-stretch gap-grid xl:grid-cols-12">
        <div className="flex min-w-0 flex-col xl:col-span-8">
          <RealtimeChartCard
            error={retry}
            history={data?.range === range ? data.history : undefined}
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
        <div className="flex min-w-0 flex-col xl:col-span-4">
          <SystemInfoCard
            snap={snap}
            isAdmin={isAdmin}
            memo={memo}
            dirty={memoChanged}
            onMemoChange={(next) => {
              setMemo(next);
              memoDirty.current = true;
              setMemoChanged(true);
              memoRevision.current += 1;
            }}
            onSaveMemo={handleSaveMemo}
          />
        </div>
      </div>

      {/* Band 4: Quick Apps Grid + Recent Tasks */}
      <div className="grid grid-cols-1 items-stretch gap-grid lg:grid-cols-12">
        <div className={isAdmin ? 'flex min-w-0 flex-col lg:col-span-7' : 'flex min-w-0 flex-col lg:col-span-12'}>
          <QuickAppsCard
            apps={data?.quick_apps ?? []}
            installedCount={data?.summary.installed_apps ?? 0}
            isAdmin={isAdmin}
            loading={!data}
            onRefresh={refreshOverview}
          />
        </div>

        {isAdmin && (
          <Card className="flex min-w-0 flex-col lg:col-span-5">
            <CardHeader>
              <CardTitle>{t('dash.recentTasks')}</CardTitle>
              <button type="button" onClick={() => navigate('/tasks')} className="overview-action">
                {t('common.viewAll')} <ChevronRight weight="bold" className="size-3" />
              </button>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col">
              {data?.recent_tasks.length ? (
                <ol className="divide-y divide-border/70">
                  {data.recent_tasks.map((task) => {
                    const timestamp = formatTimestamp(task.created_at);
                    const action = taskAction(task.action, t);
                    const title =
                      task.package === 'appstore'
                        ? action
                        : [action, taskTarget(task, t)].filter(Boolean).join(' ');
                    return (
                      <li key={task.id} className="flex min-w-0 py-1 first:pt-0 last:pb-0">
                        <button
                          type="button"
                          onClick={() => setSelectedTask({ id: task.id, title })}
                          className="-mx-2 flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-2 text-left transition-colors hover:bg-muted/60"
                        >
                          <time
                            className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
                            title={timestamp}
                          >
                            {timestamp.slice(5, 16)}
                          </time>
                          <span className="flex-1 truncate text-sm text-foreground" title={title}>
                            {title}
                          </span>
                          <StatusBadge status={task.status} />
                        </button>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="my-auto py-8 text-center text-sm text-muted-foreground">
                  {t(data ? 'common.empty' : 'common.loading')}
                </p>
              )}
            </CardContent>
          </Card>
        )}
      </div>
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
    </div>
  );
}
