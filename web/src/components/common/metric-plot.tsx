import { useEffect, useRef } from 'react';
import { observeSize } from '@/lib/viewport/resize';

import { useI18n } from '@/hooks/use-i18n';
import { echarts, type ChartOption, type LineSeriesOption } from '@/lib/monitor/echarts';
import { formatDecimal, formatPercent, formatShortTime, formatSpeed } from '@/lib/format';
import {
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  type ChartTab,
  plots,
  type PlotPoint,
  type Range,
} from '@/lib/monitor/metrics';

function formatChartAxisTime(unixSec: number, range: Range): string {
  if (range !== '7d' && range !== '30d') return formatShortTime(unixSec);
  const d = new Date(unixSec * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function MetricPlot({
  history,
  chartTab,
  dark,
  markTime,
  range = '15m',
}: {
  history?: PlotPoint[];
  chartTab: ChartTab;
  dark: boolean;
  range?: Range;
  markTime?: number;
}) {
  const { t } = useI18n();
  const previousPlot = useRef<string | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);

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
    if (!inst) return;
    if (!history?.length) {
      inst.clear();
      previousPlot.current = null;
      return;
    }
    const cpuColor = dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT;
    const memColor = dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT;
    const css = getComputedStyle(inst.getDom());
    const axisColor = css.getPropertyValue('--muted-foreground').trim();
    const splitColor = css.getPropertyValue('--border').trim();
    const textColor = css.getPropertyValue('--foreground').trim();
    const fontSize = parseInt(css.getPropertyValue('--font-size-xs'), 10);
    const plot = chartTab + range + (markTime ?? '');
    const changed = previousPlot.current !== plot;
    previousPlot.current = plot;

    const fields = plots.find(({ tab }) => tab === chartTab)?.fields;
    if (!fields) return;
    const isSpeed = chartTab === 'network' || chartTab === 'disk';
    const peak = fields.reduce(
      (max, [key]) => Math.max(max, ...history.map((row) => row[key] ?? 0)),
      0,
    );
    const yMax =
      chartTab === 'cpuMem'
        ? peak > 100
          ? Math.ceil(peak / 10) * 10
          : Math.min(100, Math.max(10, Math.ceil((peak * 1.1) / 10) * 10))
        : peak > 0
          ? undefined
          : isSpeed
            ? 1024
            : 1;
    const yFormatter = (v: number) =>
      chartTab === 'cpuMem' ? `${v}%` : isSpeed ? formatSpeed(v) : formatDecimal(v);
    const formatTooltipVal = (raw: unknown): string => {
      const value = Array.isArray(raw) ? raw[1] : raw;
      if (value == null || value === '') return '—';
      const num = Number(value);
      if (!Number.isFinite(num)) return '—';
      if (chartTab === 'cpuMem') return formatPercent(num);
      if (chartTab === 'network' || chartTab === 'disk') return formatSpeed(num);
      return formatDecimal(num);
    };

    const option: ChartOption = {
      animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      animationDuration: 420,
      animationEasing: 'cubicOut',
      animationDurationUpdate: 240,
      animationEasingUpdate: 'cubicOut',
      textStyle: { fontFamily: css.fontFamily, fontSize, color: textColor },
      grid: {
        left: 2,
        right: 10,
        top: 12,
        bottom: 4,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
      },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: css.getPropertyValue('--popover').trim(),
        borderColor: css.getPropertyValue('--border-strong').trim(),
        textStyle: { color: textColor, fontSize },
        valueFormatter: formatTooltipVal,
      },
      xAxis: {
        type: 'time',
        min: history.length > 1 ? 'dataMin' : undefined,
        max: history.length > 1 ? 'dataMax' : undefined,
        splitNumber: 6,
        axisLine: { lineStyle: { color: splitColor } },
        axisTick: { show: false },
        axisLabel: {
          color: axisColor,
          fontSize,
          hideOverlap: true,
          margin: 12,
          formatter: (ms: number) => formatChartAxisTime(ms / 1000, range),
        },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: yMax,
        minInterval: isSpeed ? 1 : undefined,
        splitNumber: 4,
        splitLine: { lineStyle: { color: splitColor, type: 'dashed' } },
        axisLabel: { color: axisColor, fontSize, formatter: yFormatter, hideOverlap: true },
      },
      series: fields.map(([field, label], index): LineSeriesOption => {
        const color = index === 0 ? cpuColor : memColor;
        const isolated = (i: number) =>
          history[i]?.[field] != null &&
          history[i - 1]?.[field] == null &&
          history[i + 1]?.[field] == null;
        const hasIsolated = history.some((_, i) => isolated(i));
        return {
          type: 'line',
          name: t(label),
          markLine:
            index === 0 && markTime !== undefined
              ? {
                  silent: true,
                  animation: false,
                  symbol: 'none',
                  label: { show: false },
                  lineStyle: { color: textColor, type: 'dashed', width: 1 },
                  data: [{ xAxis: markTime * 1000 }],
                }
              : undefined,
          color,
          smooth: 0.18,
          smoothMonotone: 'x',
          data: history.map((row) => [row.time * 1000, row[field] ?? '-']),
          encode: { x: 0, y: 1, tooltip: [1] },
          lineStyle: { width: 2, color },
          // Isolated samples between two collection gaps need a dot even when other points exist.
          showSymbol: hasIsolated,
          symbol: 'circle',
          symbolSize: hasIsolated ? (_, point) => (isolated(point.dataIndex) ? 6 : 0) : 6,
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: color + (dark ? '33' : '21') },
              { offset: 1, color: color + '02' },
            ]),
          },
        };
      }),
    };
    inst.setOption(option, { notMerge: changed });
  }, [history, chartTab, dark, range, t, markTime]);

  return <div ref={chartRef} className="absolute inset-0" />;
}
