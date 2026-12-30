import type { MessageKey } from '@/lib/i18n';

type DeviceMap = Record<string, { input: number; output: number } | null>;
export interface DeviceRates {
  time: number;
  network: DeviceMap;
  disk: DeviceMap;
}

export interface MetricSample {
  time: number;
  cpu: number;
  memory: number;
  load: number;
  download: number;
  upload: number;
  read: number;
  write: number;
}

export type Range = '15m' | '1h' | '6h' | '24h' | '7d' | '30d';
export type ChartTab = 'cpuMem' | 'network' | 'disk' | 'load';

export const CPU_COLOR_LIGHT = '#225bd2';
export const CPU_COLOR_DARK = '#82b1ff';
export const MEMORY_COLOR_LIGHT = '#008578';
export const MEMORY_COLOR_DARK = '#4ddbc3';

export type PlotPoint = Pick<MetricSample, 'time'> & Partial<Omit<MetricSample, 'time'>>;
export interface Device {
  kind: 'network' | 'disk';
  name: string;
}
export function deviceRate(rates: DeviceRates | undefined, kind: Device['kind'], name: string) {
  const collection = rates?.[kind];
  return collection && Object.hasOwn(collection, name) ? collection[name] : null;
}
export function deviceQuery({ kind, name }: Device) {
  return new URLSearchParams({ kind, device: name }).toString();
}
interface Bucket {
  count: number;
  mean: PlotPoint;
  peak: PlotPoint;
}
export interface Archive extends MetricWindow {
  devices: Device[];
  now: number;
}
export interface MetricWindow {
  device: Device | null;
  start: number;
  end: number;
  step: number;
  samples: Bucket[];
}
type Metric = Exclude<keyof MetricSample, 'time'>;
export type Mode = 'mean' | 'peak';
export const presets = [
  [15, '15m'],
  [60, '1h'],
  [360, '6h'],
  [1440, '24h'],
  [10080, '7d'],
  [43200, '30d'],
] as const satisfies readonly (readonly [number, Range])[];
export const plots: { tab: ChartTab; label: MessageKey; fields: [Metric, MessageKey][] }[] = [
  {
    tab: 'cpuMem',
    label: 'dash.tab.cpuMem',
    fields: [
      ['cpu', 'dash.cpu'],
      ['memory', 'dash.memory'],
    ],
  },
  { tab: 'load', label: 'dash.tab.load', fields: [['load', 'dash.series.load1']] },
  {
    tab: 'network',
    label: 'dash.tab.network',
    fields: [
      ['download', 'dash.series.rx'],
      ['upload', 'dash.series.tx'],
    ],
  },
  {
    tab: 'disk',
    label: 'dash.tab.disk',
    fields: [
      ['read', 'dash.series.read'],
      ['write', 'dash.series.write'],
    ],
  },
];

export function historyPoints(
  { samples, start, end, step }: MetricWindow,
  mode: Mode,
): PlotPoint[] {
  const indexed = new Map(samples.map((bucket) => [bucket.mean.time, bucket[mode]]));
  const points: PlotPoint[] = [];
  for (let time = start; time < end; time += step) points.push(indexed.get(time) ?? { time });
  return points;
}
