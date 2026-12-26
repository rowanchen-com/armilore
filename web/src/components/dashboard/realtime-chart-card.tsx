import { useEffect, useRef, useState } from 'react';
import { observeSize } from '@/lib/resize';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { echarts, type ChartOption, type LineSeriesOption } from '@/lib/echarts';
import { formatDecimal, formatPercent, formatShortTime, formatSpeed } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import {
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  type ChartTab,
  type MetricSample,
  type OverviewSnapshot,
  type Range,
} from './types';

const RANGES: Range[] = ['15m', '1h', '6h', '24h', '7d', '30d'];

function formatChartAxisTime(unixSec: number, range: Range): string {
  if (range !== '7d' && range !== '30d') return formatShortTime(unixSec);
  const d = new Date(unixSec * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

const CHART_TABS: [ChartTab, MessageKey][] = [
  ['cpuMem', 'dash.tab.cpuMem'],
  ['network', 'dash.tab.network'],
  ['disk', 'dash.tab.disk'],
  ['load', 'dash.tab.load'],
];

export function RealtimeChartCard({
  history,
  snap,
  cpuPct,
  memPct,
  range,
  onRangeChange,
  dark,
}: {
  history?: MetricSample[];
  snap?: OverviewSnapshot;
  cpuPct: number;
  memPct: number;
  range: Range;
  onRangeChange: (next: Range) => void;
  dark: boolean;
}) {
  const { t } = useI18n();
  const [chartTab, setChartTab] = useState<ChartTab>('cpuMem');
  const chartRef = useRef<HTMLDivElement | null>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);

  const latestSample = history?.[history.length - 1];

  useEffect(() => {
    const element = chartRef.current;
    if (!element) return;
    const inst = echarts.init(element, undefined, {
      devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    });
    chartInstance.current = inst;
    const stop = observeSize(element, (width, height) => {
      if (inst.isDisposed() || (inst.getWidth() === width && inst.getHeight() === height)) return;
      inst.resize({ width, height, silent: true });
    });
    return () => {
      stop();
      inst.dispose();
      chartInstance.current = null;
    };
  }, []);

  useEffect(() => {
    const inst = chartInstance.current;
    if (!inst || !history) return;
    const times = history.map((s) => formatChartAxisTime(s.time, range));
    const cpuColor = dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT;
    const memColor = dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT;
    const axisColor = dark ? '#7d8594' : '#94a3b8';
    const splitColor = dark ? '#242831' : '#edf0f5';
    const textColor = dark ? '#eceef2' : '#334155';

    let series: LineSeriesOption[];
    let yMax: number | undefined;
    let yMinInterval: number | undefined;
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
          data: history.map((s) => s.cpu),
          lineStyle: { width: 2, color: cpuColor },
          areaStyle: { color: dark ? 'rgba(59,130,246,0.14)' : 'rgba(37,99,235,0.08)' },
        },
        {
          name: t('dash.memory'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: history.map((s) => s.memory),
          lineStyle: { width: 2, color: memColor },
          areaStyle: { color: dark ? 'rgba(52,211,153,0.10)' : 'rgba(16,185,129,0.08)' },
        },
      ];
    } else if (chartTab === 'network') {
      const peak = history.reduce((m, s) => Math.max(m, s.download, s.upload), 0);
      if (peak <= 0) yMax = 1024;
      yMinInterval = 1;
      yFormatter = (v) => formatSpeed(v);
      series = [
        {
          name: t('dash.series.rx'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: history.map((s) => s.download),
          lineStyle: { width: 2, color: cpuColor },
          areaStyle: { color: dark ? 'rgba(59,130,246,0.14)' : 'rgba(37,99,235,0.08)' },
        },
        {
          name: t('dash.series.tx'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: history.map((s) => s.upload),
          lineStyle: { width: 2, color: memColor },
          areaStyle: { color: dark ? 'rgba(52,211,153,0.10)' : 'rgba(16,185,129,0.08)' },
        },
      ];
    } else if (chartTab === 'disk') {
      const peak = history.reduce((m, s) => Math.max(m, s.read, s.write), 0);
      if (peak <= 0) yMax = 1024;
      yMinInterval = 1;
      yFormatter = (v) => formatSpeed(v);
      series = [
        {
          name: t('dash.series.read'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: history.map((s) => s.read),
          lineStyle: { width: 2, color: cpuColor },
          areaStyle: { color: dark ? 'rgba(59,130,246,0.11)' : 'rgba(37,99,235,0.07)' },
        },
        {
          name: t('dash.series.write'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: history.map((s) => s.write),
          lineStyle: { width: 2, color: memColor },
          areaStyle: { color: dark ? 'rgba(52,211,153,0.09)' : 'rgba(16,185,129,0.07)' },
        },
      ];
    } else {
      const peak = history.reduce((m, s) => Math.max(m, s.load), 0);
      if (peak <= 0) yMax = 1;
      yFormatter = (v) => formatDecimal(v);
      series = [
        {
          name: t('dash.series.load1'),
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          data: history.map((s) => s.load),
          lineStyle: { width: 2, color: cpuColor },
          areaStyle: { color: dark ? 'rgba(59,130,246,0.14)' : 'rgba(37,99,235,0.09)' },
        },
      ];
    }

    const formatTooltipVal = (raw: unknown): string => {
      const num = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(num)) return '—';
      if (chartTab === 'cpuMem') return formatPercent(num);
      if (chartTab === 'network' || chartTab === 'disk') return formatSpeed(num);
      return formatDecimal(num);
    };

    const option: ChartOption = {
      animationDuration: 220,
      grid: { left: 78, right: 36, top: 24, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#1b1e24' : '#ffffff',
        borderColor: dark ? '#2f3440' : '#e2e6ee',
        textStyle: { color: textColor, fontSize: 12 },
        valueFormatter: formatTooltipVal,
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: times,
        axisLine: { lineStyle: { color: splitColor } },
        axisLabel: { color: axisColor, fontSize: 11, hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: yMax,
        minInterval: yMinInterval,
        splitLine: { lineStyle: { color: splitColor } },
        axisLabel: { color: axisColor, fontSize: 11, formatter: yFormatter },
      },
      series,
    };
    inst.setOption(option, { notMerge: true });
  }, [history, chartTab, dark, range, t]);

  return (
    <Card className="flex flex-auto flex-col">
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

        <Tabs value={range} onValueChange={(value) => onRangeChange(value as Range)}>
          <TabsList>
            {RANGES.map((r) => (
              <TabsTrigger key={r} value={r} className="px-2.5 font-mono tabular-nums">
                {r}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="flex flex-auto flex-col">
        <div className="mb-2 flex flex-wrap items-center gap-5 font-mono text-xs text-subtle-foreground tabular-nums">
          {chartTab === 'cpuMem' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT }}
                />
                {t('dash.cpu')} <strong className="text-foreground">{formatPercent(cpuPct)}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT }}
                />
                {t('dash.memory')}{' '}
                <strong className="text-foreground">{formatPercent(memPct)}</strong>
              </span>
            </>
          )}
          {chartTab === 'network' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT }}
                />
                {t('dash.series.rx')}{' '}
                <strong className="text-foreground">
                  {formatSpeed(latestSample?.download ?? 0)}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT }}
                />
                {t('dash.series.tx')}{' '}
                <strong className="text-foreground">
                  {formatSpeed(latestSample?.upload ?? 0)}
                </strong>
              </span>
            </>
          )}
          {chartTab === 'disk' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT }}
                />
                {t('dash.series.read')}{' '}
                <strong className="text-foreground">{formatSpeed(latestSample?.read ?? 0)}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT }}
                />
                {t('dash.series.write')}{' '}
                <strong className="text-foreground">{formatSpeed(latestSample?.write ?? 0)}</strong>
              </span>
            </>
          )}
          {chartTab === 'load' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT }}
                />
                {t('dash.detail.load1')}{' '}
                <strong className="text-foreground">{formatDecimal(snap?.load.load1 ?? 0)}</strong>
              </span>
              <span>
                {t('dash.detail.load5')}{' '}
                <strong className="text-foreground">{formatDecimal(snap?.load.load5 ?? 0)}</strong>
              </span>
              <span>
                {t('dash.detail.load15')}{' '}
                <strong className="text-foreground">{formatDecimal(snap?.load.load15 ?? 0)}</strong>
              </span>
            </>
          )}
        </div>
        <div className="relative min-h-[clamp(15rem,26dvh,var(--chart-height))] w-full flex-auto">
          <div ref={chartRef} className="absolute inset-0" />
        </div>
      </CardContent>
    </Card>
  );
}
