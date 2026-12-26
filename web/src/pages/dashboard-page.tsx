import { DockerIcon } from '@/components/docker-icon';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CaretRight as ChevronRight,
  ClockClockwise as Clock,
  Database,
  GlobeHemisphereEast as Globe,
  Storefront as Store,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { HostStatusCard } from '@/components/dashboard/host-status-card';
import { QuickAppsCard } from '@/components/dashboard/quick-apps-card';
import { RealtimeChartCard } from '@/components/dashboard/realtime-chart-card';
import { SystemInfoCard } from '@/components/dashboard/system-info-card';
import type { OverviewData, Range } from '@/components/dashboard/types';
import { StatusBadge } from '@/components/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

export function DashboardPage() {
  const { t } = useI18n();
  const { dark } = useTheme();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();

  const [data, setData] = useState<OverviewData | null>(null);
  const [range, setRange] = useState<Range>('15m');
  const [memo, setMemo] = useState('');
  const memoDirty = useRef(false);
  const memoRevision = useRef(0);
  const lastFull = useRef(0);
  const overviewRequest = useRef<AbortController | null>(null);

  const loadOverview = useCallback(async (r: string, silent = false, poll = false) => {
    if (poll && (document.hidden || overviewRequest.current)) return;
    overviewRequest.current?.abort();
    const controller = new AbortController();
    overviewRequest.current = controller;
    try {
      const metricsOnly = poll && Date.now() - lastFull.current < 30000;
      const res = await apiRequest<OverviewData>(
        `/overview?range=${r}${metricsOnly ? '&metrics_only=true' : ''}`,
        {
          method: 'GET',
          signal: controller.signal,
          silent,
        },
      );
      if (controller.signal.aborted) return;
      if (metricsOnly) {
        setData((old) => (old ? { ...old, snapshot: res.snapshot, history: res.history } : old));
        return;
      }
      lastFull.current = Date.now();
      setData(res);
      if (!memoDirty.current) setMemo(res.memo || '');
    } catch (err) {
      if (!silent && !controller.signal.aborted) toast.error(errorMessage(err));
    } finally {
      if (overviewRequest.current === controller) overviewRequest.current = null;
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void loadOverview(range), 0);
    const id = setInterval(() => void loadOverview(range, true, true), 5000);
    return () => {
      window.clearTimeout(initial);
      clearInterval(id);
      overviewRequest.current?.abort();
    };
  }, [range, loadOverview]);

  const refreshSilent = useCallback(() => void loadOverview(range, true), [loadOverview, range]);

  async function handleSaveMemo() {
    if (!isAdmin) return;
    try {
      const revision = memoRevision.current;
      await api.put('/dashboard/memo', { memo });
      if (memoRevision.current === revision) {
        overviewRequest.current?.abort();
        memoDirty.current = false;
      }
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const snap = data?.snapshot;
  const latestSample = data?.history?.[data.history.length - 1];
  const cpuPct = latestSample?.cpu ?? 0;
  const memPct = snap?.memory.used_percent ?? 0;
  const loadPct = snap ? Math.min(100, (snap.load.load1 / Math.max(1, snap.cpu.cores)) * 100) : 0;

  const kpis = [
    {
      label: t('dash.installedApps'),
      value: data?.summary.installed_apps ?? 0,
      icon: Store,
      path: '/apps',
      adminOnly: false,
    },
    {
      label: t('dash.websites'),
      value: data?.summary.websites ?? 0,
      icon: Globe,
      path: '/websites',
      adminOnly: false,
    },
    {
      label: t('dash.databases'),
      value: data?.summary.databases ?? 0,
      icon: Database,
      path: '/databases',
      adminOnly: true,
    },
    {
      label: t('dash.containers'),
      value: data?.summary.containers ?? 0,
      icon: DockerIcon,
      path: '/containers',
      adminOnly: true,
    },
    {
      label: t('dash.schedules'),
      value: data?.summary.schedules ?? 0,
      icon: Clock,
      path: '/schedules',
      adminOnly: true,
    },
  ].filter((kpi) => isAdmin || !kpi.adminOnly);

  return (
    <div className="flex min-w-0 flex-col gap-grid">
      <Card className="overflow-hidden">
        <div
          className={
            isAdmin
              ? 'grid grid-cols-2 divide-y divide-border sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0'
              : 'grid grid-cols-2 divide-x divide-border'
          }
        >
          {kpis.map((k) => {
            const Icon = k.icon;
            return (
              <button
                key={k.path}
                type="button"
                onClick={() => navigate(k.path)}
                className="group flex cursor-pointer flex-col justify-between px-4 py-[clamp(0.875rem,1.55dvh,2rem)] text-left transition-colors hover:bg-muted/50"
              >
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>{k.label}</span>
                  <Icon className="size-3.5 text-muted-foreground transition-colors group-hover:text-foreground" />
                </div>
                <div className="mt-2 font-mono text-kpi leading-none font-semibold text-foreground tabular-nums">
                  {k.value}
                </div>
              </button>
            );
          })}
        </div>
      </Card>

      <HostStatusCard snap={snap} cpuPct={cpuPct} memPct={memPct} loadPct={loadPct} dark={dark} />

      <div className="grid flex-auto grid-cols-1 gap-grid xl:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-grid xl:col-span-5">
          <QuickAppsCard
            apps={data?.quick_apps || []}
            isAdmin={isAdmin}
            onRefresh={refreshSilent}
          />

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
        <div className="flex min-w-0 flex-col gap-grid xl:col-span-7">
          <RealtimeChartCard
            history={data?.history}
            snap={snap}
            cpuPct={cpuPct}
            memPct={memPct}
            range={range}
            onRangeChange={setRange}
            dark={dark}
          />
          <Card>
            <CardHeader>
              <CardTitle>{t('dash.recentTasks')}</CardTitle>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => navigate('/tasks')}
                  className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-subtle-foreground hover:text-primary"
                >
                  <span>{t('common.viewAll')}</span>
                  <ChevronRight weight="bold" className="size-3" />
                </button>
              )}
            </CardHeader>
            <CardContent>
              {(data?.recent_tasks || []).length === 0 ? (
                <div className="py-7 text-center text-sm text-muted-foreground">
                  {t('common.empty')}
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {(data?.recent_tasks || []).map((task) => (
                    <div
                      key={task.id}
                      className="flex items-center justify-between gap-2 py-2.5 text-sm"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">
                          {task.package || task.target || task.action}
                        </div>
                        <div className="font-mono text-2xs text-muted-foreground tabular-nums">
                          {task.action} · {formatTimestamp(task.created_at)}
                        </div>
                      </div>
                      <StatusBadge status={task.status} />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
