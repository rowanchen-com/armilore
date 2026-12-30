import { taskAction, taskTarget } from '@/lib/tasks/actions';
import { useCallback, useRef, useState } from 'react';
import {
  CaretRight as ChevronRight,
  ClockClockwise as Clock,
  Database,
  HardDrives,
  Timer,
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
  catalog_sync?: OverviewData['catalog_sync'];
};

export function DashboardPage() {
  const { t } = useI18n();
  const { dark } = useTheme();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();

  const [data, setData] = useState<OverviewData | null>(null);
  const [range, setRange] = useState<Range>('15m');
  const [chartTab, setChartTab] = useState<ChartTab>('cpuMem');
  const [memo, setMemo] = useState('');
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
            catalog_sync: res.catalog_sync,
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
  return (
    <div className="overview tabular-nums" data-viewer={!isAdmin || undefined} aria-busy={!data}>
      <section className="overview-host" aria-label={t('dash.hostname')}>
        <div className="overview-identity">
          <svg
            className="host-orbits"
            viewBox="0 0 240 100"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden
          >
            {Array.from({ length: 12 }, (_, i) => (
              <ellipse
                key={i}
                cx="150"
                cy="116"
                rx={108 + i * 6}
                ry={54 + i * 6}
                transform="rotate(-32 150 116)"
              />
            ))}
          </svg>
          <HardDrives className="size-7 shrink-0" weight="duotone" />
          <div className="relative min-w-0">
            <h2 className="truncate text-title font-semibold" title={snap?.host.hostname}>
              {snap?.host.hostname || '—'}
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#dbe8ff]">
              <Timer className="size-4 shrink-0" />
              <span className="truncate">
                {t('dash.uptime')} {snap ? formatUptime(snap.host.uptime, t) : '—'}
              </span>
            </p>
          </div>
        </div>
        <div className="overview-links">
          {kpis.map(({ path, icon: Icon, label, value }) => (
            <button key={path} type="button" onClick={() => navigate(path)} title={label}>
              <span className="flex min-w-0 items-center gap-2 text-sm text-subtle-foreground">
                <Icon className="size-[18px] shrink-0" />
                <span className="truncate">{label}</span>
              </span>
              <strong className="text-title font-semibold">{value}</strong>
            </button>
          ))}
        </div>
      </section>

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
      <HostStatusCard
        openAlerts={data?.open_alerts ?? 0}
        snap={snap}
        cpuPct={cpuPct}
        memPct={memPct}
        loadPct={loadPct}
        dark={dark}
        onSelect={setChartTab}
      />

      <QuickAppsCard
        apps={data?.quick_apps ?? []}
        isAdmin={isAdmin}
        loading={!data}
        catalogSync={data?.catalog_sync ?? undefined}
        onRefresh={refreshOverview}
      />

      {isAdmin && (
        <Card className="overview-tasks">
          <CardHeader>
            <CardTitle>{t('dash.recentTasks')}</CardTitle>
            <button type="button" onClick={() => navigate('/tasks')} className="overview-action">
              {t('common.viewAll')} <ChevronRight weight="bold" className="size-3" />
            </button>
          </CardHeader>
          <CardContent>
            {data?.recent_tasks.length ? (
              <ol className="overview-rows">
                {data.recent_tasks.map((task) => {
                  const timestamp = formatTimestamp(task.created_at);
                  const action = taskAction(task.action, t);
                  const title =
                    task.action === 'sync' && task.package === 'appstore'
                      ? action
                      : [action, taskTarget(task, t)].filter(Boolean).join(' ');
                  return (
                    <li key={task.id} className="flex min-w-0 items-center gap-2.5">
                      <time className="shrink-0 text-xs text-muted-foreground" title={timestamp}>
                        <span>{timestamp.slice(5, 10)} </span>
                        {timestamp.slice(11, 16)}
                      </time>
                      <span className="flex-1 truncate text-sm" title={title}>
                        {title}
                      </span>
                      <StatusBadge status={task.status} />
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="my-auto py-4 text-center text-sm text-muted-foreground">
                {t(data ? 'common.empty' : 'common.loading')}
              </p>
            )}
          </CardContent>
        </Card>
      )}
      <SystemInfoCard
        snap={snap}
        isAdmin={isAdmin}
        memo={memo}
        onMemoChange={(next) => {
          setMemo(next);
          memoDirty.current = true;
          memoRevision.current += 1;
        }}
        onSaveMemo={handleSaveMemo}
      />
    </div>
  );
}
