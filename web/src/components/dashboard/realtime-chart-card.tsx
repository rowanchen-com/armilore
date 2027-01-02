import { useCallback, useState, useMemo, type ReactNode } from 'react';
import { getCachedResponse } from '@/lib/query-cache';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { MetricPlot } from '@/components/common/metric-plot';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { formatDecimal, formatPercent, formatShortTime, formatSpeed } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import {
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  deviceRate,
  deviceQuery,
  historyPoints,
  presets,
  type Device,
  type DeviceRates,
  type Archive,
  type PlotPoint,
  type ChartTab,
  type MetricSample,
  type Range,
} from '@/lib/monitor/metrics';
import type { OverviewSnapshot } from './types';

function DevicePlot({
  target,
  range,
  rates,
  dark,
}: {
  target: Device;
  range: Range;
  rates?: DeviceRates;
  dark: boolean;
}) {
  const { t } = useI18n();
  const minutes = presets.find(([, key]) => key === range)?.[0];
  const path = '/monitor/history?' + deviceQuery(target) + '&minutes=' + minutes;
  const [data, setData] = useState<{ path: string; report: Archive }>();
  const load = useCallback(
    async (read: PollFetcher) => {
      const report = await read<Archive>(path);
      setData({ path, report });
    },
    [path],
  );
  const { loadError } = usePolling(load, { delayMs: 0, pollMs: 60000 });
  const report = data?.path === path ? data.report : getCachedResponse<Archive>(path);
  const { kind, name } = target;
  const points = useMemo(() => {
    if (!report) return [];
    const history = historyPoints(report, 'mean');
    // A missing or unplugged device has no current value. Keep its archived series.
    const rate = deviceRate(rates, kind, name);
    if (rate && rates && rates.time >= report.end) {
      const { time } = rates;
      if (time > report.end + 60) history.push({ time: report.end });
      const live: PlotPoint =
        kind === 'network'
          ? { time, download: rate.input, upload: rate.output }
          : { time, read: rate.input, write: rate.output };
      history.push(live);
    } else if (!report.samples.length) return [];
    return history;
  }, [report, kind, name, rates]);
  if (loadError || !points.length)
    return (
      <div
        role="status"
        className="absolute inset-0 grid place-items-center text-sm text-muted-foreground"
      >
        {loadError || t(report ? 'mon.noSamples' : 'common.loading')}
      </div>
    );
  return <MetricPlot history={points} chartTab={kind} dark={dark} range={range} />;
}

const CHART_TABS: [ChartTab, MessageKey][] = [
  ['cpuMem', 'dash.tab.cpuMem'],
  ['network', 'dash.tab.network'],
  ['disk', 'dash.tab.disk'],
  ['load', 'dash.tab.load'],
];

export function RealtimeChartCard({
  error,
  history,
  snap,
  cpuPct,
  memPct,
  range,
  onRangeChange,
  dark,
  chartTab,
  onTabChange,
  defaults,
}: {
  defaults?: { network: string; disk: string };
  error?: ReactNode;
  history?: MetricSample[];
  snap?: OverviewSnapshot;
  cpuPct?: number;
  memPct?: number;
  range: Range;
  onRangeChange: (next: Range) => void;
  dark: boolean;
  chartTab: ChartTab;
  onTabChange: (tab: ChartTab) => void;
}) {
  const { t } = useI18n();
  const latestSample = history?.at(-1);
  const [overrides, setSelected] = useState<Partial<Record<'network' | 'disk', string>>>({});
  const selected = { network: defaults?.network ?? '', disk: defaults?.disk ?? '', ...overrides };
  const kind = chartTab === 'network' || chartTab === 'disk' ? chartTab : undefined;
  const target: Device | undefined =
    kind && selected[kind] ? { kind, name: selected[kind] } : undefined;
  const current = target && deviceRate(snap?.io, target.kind, target.name);
  const timestamp = target ? (current ? snap?.io.time : undefined) : latestSample?.time;
  const speed = (dir: 'input' | 'output', total?: number) => {
    const value = target ? current?.[dir] : total;
    return value === undefined ? '—' : formatSpeed(value);
  };
  const legend = {
    cpuMem: [
      [t('dash.cpu'), cpuPct === undefined ? '—' : formatPercent(cpuPct, 1)],
      [t('dash.memory'), memPct === undefined ? '—' : formatPercent(memPct, 1)],
    ],
    network: [
      [t('dash.series.rx'), speed('input', latestSample?.download)],
      [t('dash.series.tx'), speed('output', latestSample?.upload)],
    ],
    disk: [
      [t('dash.series.read'), speed('input', latestSample?.read)],
      [t('dash.series.write'), speed('output', latestSample?.write)],
    ],
    load: [
      [t('dash.detail.load1'), snap ? formatDecimal(snap.load.load1) : '—'],
      [t('dash.detail.load5'), snap ? formatDecimal(snap.load.load5) : '—'],
      [t('dash.detail.load15'), snap ? formatDecimal(snap.load.load15) : '—'],
    ],
  }[chartTab];

  return (
    <Card className="flex flex-1 flex-col">
      <CardHeader className="gap-y-2 sm:flex-nowrap">
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 sm:flex-nowrap">
          <CardTitle className="shrink-0">{t('dash.realtime')}</CardTitle>
          <div className="plot-choices" role="group" aria-label={t('dash.realtime')}>
            {CHART_TABS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={chartTab === key}
                onClick={() => onTabChange(key)}
              >
                {t(label)}
              </button>
            ))}
          </div>
        </div>
        <NativeSelect
          size="sm"
          wrapperClassName="w-20 shrink-0"
          aria-label={t('logs.timeRange')}
          value={range}
          onChange={(e) => onRangeChange(e.target.value as Range)}
        >
          {presets.map(([, r]) => (
            <NativeSelectOption key={r} value={r}>
              {r}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">
        <div className="plot-readings" key={chartTab}>
          {legend.map(([label, value], index) => (
            <div key={label}>
              <span className="flex items-center gap-2 text-xs text-subtle-foreground">
                {(index === 0 || chartTab !== 'load') && (
                  <span
                    className="h-0.5 w-4 rounded-full"
                    style={{
                      backgroundColor:
                        index === 0
                          ? dark
                            ? CPU_COLOR_DARK
                            : CPU_COLOR_LIGHT
                          : dark
                            ? MEMORY_COLOR_DARK
                            : MEMORY_COLOR_LIGHT,
                    }}
                  />
                )}
                {label}
              </span>
              {value && <strong className="font-semibold">{value}</strong>}
            </div>
          ))}
          {kind && (
            <NativeSelect
              aria-label={t(kind === 'network' ? 'mon.interface' : 'mon.device')}
              size="sm"
              wrapperClassName="ml-auto max-w-40 w-auto"
              value={selected[kind]}
              onChange={(e) => setSelected({ ...overrides, [kind]: e.target.value })}
            >
              <NativeSelectOption value="">{t('mon.hostTotal')}</NativeSelectOption>
              {Array.from(new Set([...Object.keys(snap?.io[kind] ?? {}), selected[kind]]))
                .filter(Boolean)
                .map((name) => (
                  <NativeSelectOption key={name} value={name}>
                    {name}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          )}
          {timestamp !== undefined && (
            <time key={timestamp} className="ml-auto text-xs text-muted-foreground">
              {formatShortTime(timestamp)}
            </time>
          )}
        </div>
        <div className="overview-plot relative w-full flex-1">
          {target ? (
            <DevicePlot target={target} rates={snap?.io} range={range} dark={dark} />
          ) : (
            <MetricPlot history={history} chartTab={chartTab} dark={dark} range={range} />
          )}
          {error ? (
            <div className="absolute inset-0 grid place-items-center overflow-auto bg-card/75">
              {error}
            </div>
          ) : (
            !target &&
            !history?.length && (
              <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">
                {t(history ? 'common.empty' : 'common.loading')}
              </div>
            )
          )}
        </div>
      </CardContent>
    </Card>
  );
}
