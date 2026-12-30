import { dockerBytes as bytes } from '@/lib/docker/resources';
import { useMemo, useState } from 'react';
import { MetricPlot } from '@/components/common/metric-plot';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { formatPercent, formatShortTime, formatSpeed } from '@/lib/format';
import {
  type PlotPoint,
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
} from '@/lib/monitor/metrics';
import { cn } from '@/lib/utils';

export interface DockerSample {
  time: number;
  data: Record<string, unknown>;
}

function percent(raw: unknown) {
  const n = typeof raw === 'string' ? Number.parseFloat(raw) : NaN;
  return Number.isFinite(n) ? n : undefined;
}
function counters(raw: unknown) {
  return typeof raw === 'string' ? raw.split('/').map(bytes) : [];
}
function speed(current: number | undefined, previous: number | undefined, elapsed: number) {
  if (
    current === undefined ||
    previous === undefined ||
    current < previous ||
    elapsed <= 0 ||
    elapsed > 15
  )
    return;
  return (current - previous) / elapsed;
}

function historyFrom(samples: DockerSample[]) {
  const history: PlotPoint[] = [];
  let prev:
    | { time: number; net: (number | undefined)[]; block: (number | undefined)[] }
    | undefined;
  for (const { time, data } of samples) {
    const net = counters(data.NetIO);
    const block = counters(data.BlockIO);
    const point: PlotPoint = { time, cpu: percent(data.CPUPerc), memory: percent(data.MemPerc) };
    if (prev) {
      const elapsed = time - prev.time;
      if (elapsed > 15) history.push({ time: prev.time + elapsed / 2 });
      point.download = speed(net[0], prev.net[0], elapsed);
      point.upload = speed(net[1], prev.net[1], elapsed);
      point.read = speed(block[0], prev.block[0], elapsed);
      point.write = speed(block[1], prev.block[1], elapsed);
    }
    history.push(point);
    prev = { time, net, block };
  }
  return history;
}

const series = {
  cpuMem: [
    ['cpu', 'dash.cpu'],
    ['memory', 'dash.memory'],
  ],
  network: [
    ['download', 'dash.series.rx'],
    ['upload', 'dash.series.tx'],
  ],
  disk: [
    ['read', 'dash.series.read'],
    ['write', 'dash.series.write'],
  ],
} as const;
type Group = keyof typeof series;

export default function DockerStats({ samples, full }: { samples: DockerSample[]; full: boolean }) {
  const { t } = useI18n();
  const { dark } = useTheme();
  const [tab, setTab] = useState<Group>('cpuMem');
  const history = useMemo(() => historyFrom(samples), [samples]);
  const current = history.at(-1)!;
  const { data, time } = samples.at(-1)!;
  const colors = dark ? [CPU_COLOR_DARK, MEMORY_COLOR_DARK] : [CPU_COLOR_LIGHT, MEMORY_COLOR_LIGHT];
  const hasNumbers = history.some((row) => series[tab].some(([key]) => row[key] !== undefined));
  return (
    <div className="min-w-0 space-y-3">
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as Group)}
        className="overflow-x-auto"
      >
        <TabsList>
          <TabsTrigger value="cpuMem">{t('dash.tab.cpuMem')}</TabsTrigger>
          <TabsTrigger value="network">{t('dash.tab.network')}</TabsTrigger>
          <TabsTrigger value="disk">{t('dash.tab.disk')}</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm tabular-nums">
        {series[tab].map(([key, label], index) => {
          const n = current[key];
          return (
            <span key={key} className="flex items-center gap-2">
              <span className="h-0.5 w-4" style={{ backgroundColor: colors[index] }} />
              {t(label)}
              <strong>
                {n === undefined ? '—' : tab === 'cpuMem' ? formatPercent(n) : formatSpeed(n)}
              </strong>
            </span>
          );
        })}
        <time className="ml-auto text-xs text-muted-foreground">{formatShortTime(time)}</time>
      </div>
      <div
        className={cn(
          'relative min-h-40',
          full ? 'h-[calc(100dvh-20rem)]' : 'h-[clamp(10rem,32dvh,24rem)]',
        )}
      >
        {hasNumbers ? (
          <MetricPlot history={history} chartTab={tab} dark={dark} />
        ) : (
          <p className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">
            {t(tab === 'cpuMem' ? 'common.empty' : 'containers.awaitRate')}
          </p>
        )}
      </div>
      {tab !== 'cpuMem' && (
        <p className="text-xs text-muted-foreground">{t('containers.estimatedRates')}</p>
      )}
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
        {(
          [
            ['CPUPerc', 'dash.cpu'],
            ['MemUsage', 'containers.ram'],
            ['MemPerc', 'containers.memPct'],
            ['NetIO', 'containers.netIO'],
            ['BlockIO', 'containers.blockIO'],
            ['PIDs', 'containers.pids'],
          ] as const
        ).map(([key, label]) => (
          <div key={key} className="min-w-0 rounded-md border bg-muted/25 px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t(label)}</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums [overflow-wrap:anywhere]">
              {String(data[key] ?? '—')}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
