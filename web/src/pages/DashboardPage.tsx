import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as echarts from 'echarts';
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
import { toast } from 'sonner';
import { api, apiUrl } from '@/lib/api';
import { formatBytes, formatShortTime, formatSpeed, formatTimestamp, formatUptime } from '@/lib/format';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';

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
  recent_tasks: { id: number; package: string; action: string; target: string; status: string; created_at: number }[];
  memo: string;
}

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
      <div className="text-[12px] font-medium text-[var(--ar-text-secondary)] truncate max-w-[110px]">
        {label}
      </div>
      <div className="relative" style={{ width: 'var(--ar-gauge-size)', height: 'var(--ar-gauge-size)' }}>
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke="var(--ar-border)"
            strokeWidth="8"
          />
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
          <span className="font-mono-num text-[16px] font-semibold text-[var(--ar-text)]">
            {clamped.toFixed(1)}%
          </span>
        </div>
      </div>
      <div className="font-mono-num text-[12px] text-[var(--ar-text-muted)] text-center truncate max-w-[130px]">
        {subtext}
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { dark, locale, t } = useTheme();
  const { session } = useAuth();
  const navigate = useNavigate();
  const isAdmin = session?.user.role === 'admin';

  const [data, setData] = useState<OverviewData | null>(null);
  const [range, setRange] = useState<'15m' | '1h' | '6h' | '24h'>('15m');
  const [chartTab, setChartTab] = useState<'cpuMem' | 'network' | 'disk' | 'load'>('cpuMem');
  const [infoTab, setInfoTab] = useState<'info' | 'memo'>('info');
  const [hideIp, setHideIp] = useState(false);
  const [memo, setMemo] = useState('');
  const [memoDirty, setMemoDirty] = useState(false);

  const chartRef = useRef<HTMLDivElement | null>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);

  const loadOverview = useCallback(
    async (r: string, silent = false) => {
      try {
        const res = await api.get<OverviewData>(`/overview?range=${r}`, silent);
        setData(res);
        setMemo((prev) => (memoDirty ? prev : res.memo || ''));
      } catch {
        // silent retry on next tick
      }
    },
    [memoDirty]
  );

  useEffect(() => {
    void loadOverview(range, false);
    const id = setInterval(() => void loadOverview(range, true), 5000);
    return () => clearInterval(id);
  }, [range, loadOverview]);

  // ECharts telemetry rendering with smooth non-flashing updates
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

    let series: echarts.SeriesOption[] = [];
    let yMax: number | undefined = undefined;
    let yFormatter = (v: number) => `${v}`;

    if (chartTab === 'cpuMem') {
      yMax = 100;
      yFormatter = (v) => `${v}%`;
      series = [
        {
          name: 'CPU',
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.cpu),
          lineStyle: { width: 2, color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.08)' },
        },
        {
          name: t('dash.memory'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.memory),
          lineStyle: { width: 2, color: '#10b981' },
          areaStyle: { color: 'rgba(16,185,129,0.08)' },
        },
      ];
    } else if (chartTab === 'network') {
      yFormatter = (v) => formatSpeed(v);
      series = [
        {
          name: 'RX',
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.download),
          lineStyle: { width: 2, color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.08)' },
        },
        {
          name: 'TX',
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
          name: 'Read',
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.read),
          lineStyle: { width: 2, color: '#6366f1' },
        },
        {
          name: 'Write',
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
          name: 'Load 1m',
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: samples.map((s) => s.load),
          lineStyle: { width: 2, color: '#0ea5e9' },
          areaStyle: { color: 'rgba(14,165,233,0.1)' },
        },
      ];
    }

    inst.setOption(
      {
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
      },
      { notMerge: true }
    );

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
    { label: t('dash.installedApps'), value: data?.summary.installed_apps ?? 0, icon: Store, path: '/apps', adminOnly: false },
    { label: t('dash.websites'), value: data?.summary.websites ?? 0, icon: Globe, path: '/websites', adminOnly: false },
    { label: t('dash.databases'), value: data?.summary.databases ?? 0, icon: Database, path: '/databases', adminOnly: true },
    { label: t('dash.containers'), value: data?.summary.containers ?? 0, icon: Box, path: '/containers', adminOnly: true },
    { label: t('dash.schedules'), value: data?.summary.schedules ?? 0, icon: Clock, path: '/schedules', adminOnly: true },
  ].filter((kpi) => isAdmin || !kpi.adminOnly);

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
    <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] xl:grid-cols-12">
      {/* Left 8 Columns */}
      <div className="space-y-[var(--ar-grid-gap)] xl:col-span-8">
        {/* Top 5 KPIs */}
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              {t('dash.overview')}
            </CardTitle>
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
                    className="group flex flex-col justify-between rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-3.5 text-left hover:border-[var(--ar-accent)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-[var(--ar-fs-xs)] text-[var(--ar-text-muted)]">
                      <span>{k.label}</span>
                      <Icon className="h-4 w-4 text-[var(--ar-text-muted)] group-hover:text-[var(--ar-accent)] transition-colors" />
                    </div>
                    <div className="font-mono-num mt-2 text-[var(--ar-fs-kpi)] font-semibold leading-none text-[var(--ar-text)]">
                      {k.value}
                    </div>
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Host Status Rings */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2.5">
              <CardTitle>
                <span className="ar-title-mark" />
                {t('dash.hostStatus')}
              </CardTitle>
              {snap && (
                <span className="font-mono-num hidden sm:inline-flex items-center rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] px-2 py-0.5 text-[12px] text-[var(--ar-text-secondary)]">
                  {snap.cpu.cores}C · {formatBytes(snap.memory.total)}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => navigate('/monitor')}
              className="inline-flex items-center gap-1 text-[var(--ar-fs-xs)] font-medium text-[var(--ar-text-secondary)] hover:text-[var(--ar-accent)] cursor-pointer"
            >
              <span>{t('nav.monitor')}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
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
                  snap ? `${formatBytes(snap.memory.used)} / ${formatBytes(snap.memory.total)}` : '—'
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

        {/* Real-Time Telemetry Chart */}
        <Card>
          <CardHeader className="flex-wrap">
            <div className="flex flex-wrap items-center gap-3">
              <CardTitle>
                <span className="ar-title-mark" />
                {t('dash.realtime')}
              </CardTitle>
              <div className="ar-segmented">
                {(
                  [
                    ['cpuMem', t('dash.tab.cpuMem')],
                    ['network', t('dash.tab.network')],
                    ['disk', t('dash.tab.disk')],
                    ['load', t('dash.tab.load')],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    data-active={chartTab === key}
                    onClick={() => setChartTab(key)}
                    className="ar-segmented-btn"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="ar-segmented">
              {(['15m', '1h', '6h', '24h'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  data-active={range === r}
                  onClick={() => setRange(r)}
                  className="ar-segmented-btn font-mono-num px-2.5"
                >
                  {r}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            {chartTab === 'cpuMem' && (
              <div className="mb-2 flex items-center gap-5 text-[12px] font-mono-num text-[var(--ar-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#2563eb]" />
                  CPU <strong className="text-[var(--ar-text)]">{cpuPct.toFixed(1)}%</strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#10b981]" />
                  {t('dash.memory')}{' '}
                  <strong className="text-[var(--ar-text)]">{memPct.toFixed(1)}%</strong>
                </span>
              </div>
            )}
            <div ref={chartRef} style={{ width: '100%', height: 'var(--ar-chart-h)' }} />
          </CardContent>
        </Card>
      </div>

      {/* Right 4 Columns */}
      <div className="space-y-[var(--ar-grid-gap)] xl:col-span-4">
        {/* System Info & Memo */}
        <Card>
          <CardHeader>
            <div className="ar-segmented">
              <button
                type="button"
                data-active={infoTab === 'info'}
                onClick={() => setInfoTab('info')}
                className="ar-segmented-btn"
              >
                {t('dash.systemInfo')}
              </button>
              <button
                type="button"
                data-active={infoTab === 'memo'}
                onClick={() => setInfoTab('memo')}
                className="ar-segmented-btn"
              >
                {t('dash.memo')}
              </button>
            </div>
            {infoTab === 'info' && (
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setHideIp((v) => !v)}
                  title="Toggle IP"
                >
                  {hideIp ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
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
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            )}
          </CardHeader>
          <CardContent>
            {infoTab === 'info' ? (
              <dl className="divide-y divide-[var(--ar-border)] text-[var(--ar-fs-sm)]">
                {[
                  [t('dash.hostname'), snap?.host.hostname || '—', false],
                  [
                    t('dash.os'),
                    snap ? `${snap.host.platform} ${snap.host.platform_version}`.trim() : '—',
                    false,
                  ],
                  [t('dash.kernel'), snap?.host.kernel_version || '—', true],
                  [t('dash.arch'), snap?.host.kernel_arch || '—', true],
                  [
                    t('dash.ip'),
                    hideIp ? '•••.•••.•••.•••' : snap?.host.ips?.[0] || '127.0.0.1',
                    true,
                  ],
                  [t('dash.uptime'), snap ? formatUptime(snap.host.uptime, locale) : '—', false],
                  [t('dash.procs'), snap ? String(snap.host.procs) : '—', true],
                ].map(([label, val, mono]) => (
                  <div key={String(label)} className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-[var(--ar-text-muted)]">{label}</dt>
                    <dd
                      className={`truncate text-right font-medium text-[var(--ar-text)] ${
                        mono ? 'font-mono-num' : ''
                      }`}
                    >
                      {val}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <div className="space-y-3">
                {!isAdmin && (
                  <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-warn)]/30 bg-[var(--ar-warn-soft)] px-3 py-2 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
                    {t('dash.memoReadOnly')}
                  </div>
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
                      <Save className="h-3.5 w-3.5" />
                      {t('common.save')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Quick Apps — STRICTLY installed apps with preference.home === true */}
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              {t('dash.quickApps')}
            </CardTitle>
            <button
              type="button"
              onClick={() => navigate('/apps')}
              className="inline-flex items-center gap-1 text-[var(--ar-fs-xs)] font-medium text-[var(--ar-text-secondary)] hover:text-[var(--ar-accent)] cursor-pointer"
            >
              <span>{t('nav.apps')}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </CardHeader>
          <CardContent>
            {(data?.quick_apps || []).length === 0 ? (
              <div className="rounded-[var(--ar-radius-sm)] border border-dashed border-[var(--ar-border-strong)] bg-[var(--ar-surface-subtle)] px-4 py-7 text-center text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
                {t('dash.quickAppsEmpty')}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {(data?.quick_apps || []).map((app) => (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => navigate(`/apps?focus=${encodeURIComponent(app.id)}`)}
                    className="flex items-center gap-2.5 rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-3 text-left hover:border-[var(--ar-accent)] transition-colors cursor-pointer"
                  >
                    {app.has_logo ? (
                      <img
                        src={apiUrl(`/apps/${app.id}/logo`)}
                        alt={app.name}
                        className="h-7 w-7 rounded object-contain shrink-0"
                      />
                    ) : (
                      <Store className="h-6 w-6 text-[var(--ar-accent)] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-[var(--ar-fs-sm)] font-medium text-[var(--ar-text)]">
                        {app.name}
                      </div>
                      <div className="font-mono-num truncate text-[11px] text-[var(--ar-text-muted)]">
                        {app.version}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent Tasks */}
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              {t('dash.recentTasks')}
            </CardTitle>
            {isAdmin && (
              <button
                type="button"
                onClick={() => navigate('/tasks')}
                className="inline-flex items-center gap-1 text-[var(--ar-fs-xs)] font-medium text-[var(--ar-text-secondary)] hover:text-[var(--ar-accent)] cursor-pointer"
              >
                <span>{t('common.viewAll')}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )}
          </CardHeader>
          <CardContent>
            {(data?.recent_tasks || []).length === 0 ? (
              <div className="py-7 text-center text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
                {t('common.empty')}
              </div>
            ) : (
              <div className="divide-y divide-[var(--ar-border)]">
                {(data?.recent_tasks || []).map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center justify-between gap-2 py-2.5 text-[var(--ar-fs-sm)]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--ar-text)]">
                        {task.package || task.target || task.action}
                      </div>
                      <div className="font-mono-num text-[11px] text-[var(--ar-text-muted)]">
                        {task.action} · {formatTimestamp(task.created_at)}
                      </div>
                    </div>
                    <Badge
                      variant={
                        task.status === 'success'
                          ? 'success'
                          : task.status === 'failed'
                            ? 'danger'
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
