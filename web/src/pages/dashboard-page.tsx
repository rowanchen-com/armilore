import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Eye,
  EyeOff,
  Globe,
  Save,
  Store,
} from 'lucide-react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { api, apiUrl } from '@/lib/api';
import { echarts, type ChartOption, type LineSeriesOption } from '@/lib/echarts';
import {
  formatBytes,
  formatShortTime,
  formatSpeed,
  formatTimestamp,
  formatUptime,
} from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface MetricSample {
  time: number;
  cpu: number;
  memory: number;
  load: number;
  download: number;
  upload: number;
  read: number;
  write: number;
}

interface OverviewData {
  snapshot: {
    host: {
      hostname: string;
      platform: string;
      platform_version: string;
      kernel_version: string;
      kernel_arch: string;
      uptime: number;
      procs: number;
      ips: string[];
    };
    cpu: { model_name: string; cores: number; per_core: number[] };
    memory: { total: number; used: number; available: number; used_percent: number };
    load: { load1: number; load5: number; load15: number };
    disks: { path: string; size: number; used: number; free: number; percent: number }[];
  };
  history: MetricSample[];
  summary: {
    installed_apps: number;
    catalog_apps: number;
    websites: number;
    databases: number;
    containers: number;
    schedules: number;
  };
  quick_apps: { id: string; name: string; version: string; has_logo: boolean; state: string }[];
  recent_tasks: {
    id: number;
    package: string;
    action: string;
    target: string;
    status: string;
    created_at: number;
  }[];
  memo: string;
}

type Range = '15m' | '1h' | '6h' | '24h';
type ChartTab = 'cpuMem' | 'network' | 'disk' | 'load';
type InfoTab = 'info' | 'memo';

const RANGES: Range[] = ['15m', '1h', '6h', '24h'];

const CHART_TABS: [ChartTab, MessageKey][] = [
  ['cpuMem', 'dash.tab.cpuMem'],
  ['network', 'dash.tab.network'],
  ['disk', 'dash.tab.disk'],
  ['load', 'dash.tab.load'],
];

/** CPU and memory series colors, shared by the chart and its legend. */
const CPU_COLOR = '#2563eb';
const MEMORY_COLOR = '#10b981';

function StatusRing({
  label,
  percent,
  subtext,
  color,
}: {
  label: string;
  percent: number;
  subtext: string;
  color: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 42;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="max-w-[110px] truncate text-xs font-medium text-subtle-foreground">
        {label}
      </div>
      <div className="relative size-gauge">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90">
          <circle cx="50" cy="50" r={r} fill="none" strokeWidth="8" className="stroke-border" />
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            style={{ transition: 'stroke-dashoffset 400ms ease' }}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="font-mono text-title font-semibold text-foreground tabular-nums">
            {clamped.toFixed(1)}%
          </span>
        </div>
      </div>
      <div className="max-w-[130px] truncate text-center font-mono text-xs text-muted-foreground tabular-nums">
        {subtext}
      </div>
    </div>
  );
}

/** Link to another page, shown on the right of a card header. */
function HeaderLink({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate();

  return (
    <button
      type="button"
      onClick={() => navigate(to)}
      className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-subtle-foreground hover:text-primary"
    >
      <span>{label}</span>
      <ChevronRight className="size-3.5" />
    </button>
  );
}

export function DashboardPage() {
  const { locale, t } = useI18n();
  const { dark } = useTheme();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();

  const [data, setData] = useState<OverviewData | null>(null);
  const [range, setRange] = useState<Range>('15m');
  const [chartTab, setChartTab] = useState<ChartTab>('cpuMem');
  const [infoTab, setInfoTab] = useState<InfoTab>('info');
  const [hideIp, setHideIp] = useState(false);
  const [memo, setMemo] = useState('');
  const [memoDirty, setMemoDirty] = useState(false);

  const chartRef = useRef<HTMLDivElement | null>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);

  const loadOverview = useCallback(
    (r: string, silent = false) =>
      api
        .get<OverviewData>(`/overview?range=${r}`, silent)
        .then((res) => {
          setData(res);
          setMemo((prev) => (memoDirty ? prev : res.memo || ''));
        })
        .catch(() => {
          // The next poll retries.
        }),
    [memoDirty],
  );

  useEffect(() => {
    void loadOverview(range, false);
    const id = setInterval(() => void loadOverview(range, true), 5000);
    return () => clearInterval(id);
  }, [range, loadOverview]);

  // The chart instance is created once and updated in place, so the 5 s refresh does not flash.
  useEffect(() => {
    if (!chartRef.current || !data) return;
    if (!chartInstance.current) {
      chartInstance.current = echarts.init(chartRef.current);
    }
    const inst = chartInstance.current;
    const samples = data.history || [];
    const times = samples.map((s) => formatShortTime(s.time));
    const axisColor = dark ? '#64748b' : '#94a3b8';
    const splitColor = dark ? '#1f2433' : '#edf0f5';
    const textColor = dark ? '#cbd5e1' : '#334155';

    let series: LineSeriesOption[];
    let yMax: number | undefined;
    let yFormatter = (v: number) => `${v}`;

    if (chartTab === 'cpuMem') {
      yMax = 100;
      yFormatter = (v) => `${v}%`;
      series = [
        {
          name: t('dash.cpu'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.cpu),
          lineStyle: { width: 2, color: CPU_COLOR },
          areaStyle: { color: 'rgba(37,99,235,0.08)' },
        },
        {
          name: t('dash.memory'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.memory),
          lineStyle: { width: 2, color: MEMORY_COLOR },
          areaStyle: { color: 'rgba(16,185,129,0.08)' },
        },
      ];
    } else if (chartTab === 'network') {
      yFormatter = (v) => formatSpeed(v);
      series = [
        {
          name: t('dash.series.rx'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.download),
          lineStyle: { width: 2, color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.08)' },
        },
        {
          name: t('dash.series.tx'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.upload),
          lineStyle: { width: 2, color: '#f59e0b' },
          areaStyle: { color: 'rgba(245,158,11,0.08)' },
        },
      ];
    } else if (chartTab === 'disk') {
      yFormatter = (v) => formatSpeed(v);
      series = [
        {
          name: t('dash.series.read'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.read),
          lineStyle: { width: 2, color: '#6366f1' },
        },
        {
          name: t('dash.series.write'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.write),
          lineStyle: { width: 2, color: '#ec4899' },
        },
      ];
    } else {
      series = [
        {
          name: t('dash.series.load1'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.load),
          lineStyle: { width: 2, color: '#0ea5e9' },
          areaStyle: { color: 'rgba(14,165,233,0.1)' },
        },
      ];
    }

    const option: ChartOption = {
      animationDuration: 220,
      grid: { left: 54, right: 18, top: 24, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#13161f' : '#ffffff',
        borderColor: dark ? '#222736' : '#e2e6ee',
        textStyle: { color: textColor, fontSize: 12 },
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: times,
        axisLine: { lineStyle: { color: splitColor } },
        axisLabel: { color: axisColor, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: yMax,
        splitLine: { lineStyle: { color: splitColor } },
        axisLabel: { color: axisColor, fontSize: 11, formatter: yFormatter },
      },
      series,
    };
    inst.setOption(option, { notMerge: true });

    const onResize = () => inst.resize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [data, chartTab, dark, t]);

  useEffect(() => {
    return () => {
      chartInstance.current?.dispose();
      chartInstance.current = null;
    };
  }, []);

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
      icon: Box,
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

  const systemInfo: [label: string, value: string, mono: boolean][] = [
    [t('dash.hostname'), snap?.host.hostname || '—', false],
    [
      t('dash.os'),
      snap ? `${snap.host.platform} ${snap.host.platform_version}`.trim() : '—',
      false,
    ],
    [t('dash.kernel'), snap?.host.kernel_version || '—', true],
    [t('dash.arch'), snap?.host.kernel_arch || '—', true],
    [t('dash.ip'), hideIp ? '•••.•••.•••.•••' : snap?.host.ips?.[0] || '127.0.0.1', true],
    [t('dash.uptime'), snap ? formatUptime(snap.host.uptime, locale) : '—', false],
    [t('dash.procs'), snap ? String(snap.host.procs) : '—', true],
  ];

  async function handleSaveMemo() {
    if (!isAdmin) return;
    try {
      await api.put('/dashboard/memo', { memo });
      setMemoDirty(false);
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(String(err));
    }
  }

  return (
    <div className="grid grid-cols-1 gap-grid xl:grid-cols-12">
      <div className="space-y-grid xl:col-span-8">
        <Card>
          <CardHeader>
            <CardTitle>{t('dash.overview')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {kpis.map((k) => {
                const Icon = k.icon;
                return (
                  <button
                    key={k.path}
                    type="button"
                    onClick={() => navigate(k.path)}
                    className="group flex cursor-pointer flex-col justify-between rounded-md border bg-muted p-3.5 text-left transition-colors hover:border-primary"
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{k.label}</span>
                      <Icon className="size-4 text-muted-foreground transition-colors group-hover:text-primary" />
                    </div>
                    <div className="mt-2 font-mono text-kpi leading-none font-semibold text-foreground tabular-nums">
                      {k.value}
                    </div>
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2.5">
              <CardTitle>{t('dash.hostStatus')}</CardTitle>
              {snap && (
                <span className="hidden items-center rounded-sm border bg-muted px-2 py-0.5 font-mono text-xs text-subtle-foreground tabular-nums sm:inline-flex">
                  {snap.cpu.cores}C · {formatBytes(snap.memory.total)}
                </span>
              )}
            </div>
            <HeaderLink to="/monitor" label={t('nav.monitor')} />
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
              <StatusRing
                label={t('dash.load')}
                percent={loadPct}
                subtext={loadPct > 80 ? t('dash.loadBusy') : t('dash.loadSmooth')}
                color={loadPct > 80 ? '#f59e0b' : '#10b981'}
              />
              <StatusRing
                label={t('dash.cpu')}
                percent={cpuPct}
                subtext={`${snap?.cpu.cores ?? 0} ${t('dash.cores')}`}
                color="#2563eb"
              />
              <StatusRing
                label={t('dash.memory')}
                percent={memPct}
                subtext={
                  snap
                    ? `${formatBytes(snap.memory.used)} / ${formatBytes(snap.memory.total)}`
                    : '—'
                }
                color={memPct > 85 ? '#ef4444' : '#0ea5e9'}
              />
              {(snap?.disks || []).slice(0, 2).map((d) => (
                <StatusRing
                  key={d.path}
                  label={d.path}
                  percent={d.percent}
                  subtext={`${formatBytes(d.used)} / ${formatBytes(d.size)}`}
                  color={d.percent > 85 ? '#f59e0b' : '#10b981'}
                />
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-wrap">
            <div className="flex flex-wrap items-center gap-3">
              <CardTitle>{t('dash.realtime')}</CardTitle>
              <Tabs value={chartTab} onValueChange={(value) => setChartTab(value as ChartTab)}>
                <TabsList>
                  {CHART_TABS.map(([key, labelKey]) => (
                    <TabsTrigger key={key} value={key}>
                      {t(labelKey)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>

            <Tabs value={range} onValueChange={(value) => setRange(value as Range)}>
              <TabsList>
                {RANGES.map((r) => (
                  <TabsTrigger key={r} value={r} className="px-2.5 font-mono tabular-nums">
                    {r}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </CardHeader>
          <CardContent>
            {chartTab === 'cpuMem' && (
              <div className="mb-2 flex items-center gap-5 font-mono text-xs text-subtle-foreground tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ backgroundColor: CPU_COLOR }} />
                  {t('dash.cpu')} <strong className="text-foreground">{cpuPct.toFixed(1)}%</strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ backgroundColor: MEMORY_COLOR }} />
                  {t('dash.memory')}{' '}
                  <strong className="text-foreground">{memPct.toFixed(1)}%</strong>
                </span>
              </div>
            )}
            <div ref={chartRef} className="h-chart w-full" />
          </CardContent>
        </Card>
      </div>

      <div className="space-y-grid xl:col-span-4">
        <Card>
          <CardHeader>
            <Tabs value={infoTab} onValueChange={(value) => setInfoTab(value as InfoTab)}>
              <TabsList>
                <TabsTrigger value="info">{t('dash.systemInfo')}</TabsTrigger>
                <TabsTrigger value="memo">{t('dash.memo')}</TabsTrigger>
              </TabsList>
            </Tabs>
            {infoTab === 'info' && (
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setHideIp((v) => !v)}
                  title={t('dash.toggleIp')}
                >
                  {hideIp ? <EyeOff /> : <Eye />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => {
                    const summary = `${snap?.host.hostname || ''} | ${snap?.host.platform || ''} | ${snap?.host.ips?.[0] || ''}`;
                    navigator.clipboard?.writeText(summary);
                    toast.success(t('common.copied'));
                  }}
                  title={t('common.copy')}
                >
                  <Copy />
                </Button>
              </div>
            )}
          </CardHeader>
          <CardContent>
            {infoTab === 'info' ? (
              <dl className="divide-y divide-border text-sm">
                {systemInfo.map(([label, value, mono]) => (
                  <div key={label} className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{label}</dt>
                    <dd
                      className={cn(
                        'truncate text-right font-medium text-foreground',
                        mono && 'font-mono tabular-nums',
                      )}
                    >
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <div className="space-y-3">
                {!isAdmin && (
                  <Alert variant="warning" className="text-xs text-subtle-foreground">
                    <AlertDescription>{t('dash.memoReadOnly')}</AlertDescription>
                  </Alert>
                )}
                <Textarea
                  value={memo}
                  readOnly={!isAdmin}
                  onChange={(e) => {
                    if (!isAdmin) return;
                    setMemo(e.target.value);
                    setMemoDirty(true);
                  }}
                  placeholder={t('dash.memoPlaceholder')}
                  className="min-h-[196px]"
                />
                {isAdmin && (
                  <div className="flex justify-end">
                    <Button size="sm" onClick={handleSaveMemo}>
                      <Save className="size-3.5" />
                      {t('common.save')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('dash.quickApps')}</CardTitle>
            <HeaderLink to="/apps" label={t('nav.apps')} />
          </CardHeader>
          <CardContent>
            {/* The backend sends only installed apps whose preference.home is set. */}
            {(data?.quick_apps || []).length === 0 ? (
              <div className="rounded-md border border-dashed border-border-strong bg-muted px-4 py-7 text-center text-sm text-muted-foreground">
                {t('dash.quickAppsEmpty')}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {(data?.quick_apps || []).map((app) => (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => navigate(`/apps?focus=${encodeURIComponent(app.id)}`)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md border bg-muted p-3 text-left transition-colors hover:border-primary"
                  >
                    {app.has_logo ? (
                      <img
                        src={apiUrl(`/apps/${app.id}/logo`)}
                        alt={app.name}
                        className="size-7 shrink-0 rounded object-contain"
                      />
                    ) : (
                      <Store className="size-6 shrink-0 text-primary" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-foreground">{app.name}</div>
                      <div className="truncate font-mono text-2xs text-muted-foreground tabular-nums">
                        {app.version}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('dash.recentTasks')}</CardTitle>
            {isAdmin && <HeaderLink to="/tasks" label={t('common.viewAll')} />}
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
                    <Badge
                      variant={
                        task.status === 'success'
                          ? 'success'
                          : task.status === 'failed'
                            ? 'destructive'
                            : 'default'
                      }
                    >
                      {task.status}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
