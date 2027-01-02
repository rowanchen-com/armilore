import { useState } from 'react';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatDecimal, formatPercent } from '@/lib/format';
import {
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  type ChartTab,
} from '@/lib/monitor/metrics';
import type { OverviewSnapshot } from './types';

// Leave two pixels for antialiasing on each edge of the 100px outer diameter.
const RING_SIZE = 104;
const RING_STROKE = 7;
const RING_RADIUS = (RING_SIZE - RING_STROKE - 4) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function CircularRingGauge({
  label,
  percent,
  subtext,
  color,
  details,
  ranking,
  onSelect,
}: {
  label: string;
  percent?: number;
  onSelect: () => void;
  subtext: string;
  color: string;
  ranking?: { label: string; rows: { pid: number; name: string; value: string }[] };
  details?: [string, string][];
}) {
  const clamped = Math.max(0, Math.min(100, percent ?? 0));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);

  const gauge = (
    <button
      type="button"
      onClick={onSelect}
      className="overview-gauge group flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-lg px-2 py-1.5 text-center transition-colors duration-150 hover:bg-muted/45 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <div className="relative grid aspect-square w-[104px] max-w-full place-items-center">
        <svg
          width={RING_SIZE}
          height={RING_SIZE}
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          className="size-full -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={RING_STROKE}
          />
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke={color}
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
            className="transition-[stroke-dashoffset,stroke] duration-500 ease-out"
          />
        </svg>
        <strong className="absolute text-lg font-semibold tracking-tight text-foreground tabular-nums transition-colors group-hover:text-primary">
          {percent === undefined ? '—' : formatPercent(percent, 1)}
        </strong>
      </div>
      <span className="max-w-full truncate text-xs font-medium text-foreground" title={label}>
        {label}
      </span>
      <span
        className="max-w-full truncate text-xs text-muted-foreground tabular-nums"
        title={subtext}
      >
        {subtext}
      </span>
    </button>
  );

  if (!details?.length) return gauge;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{gauge}</TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="center"
        sideOffset={6}
        className="w-max max-w-[320px] rounded-md border bg-popover p-3 text-popover-foreground shadow-lg dark:border-border dark:bg-popover dark:text-popover-foreground dark:shadow-lg"
      >
        <div className="mb-1.5 font-semibold wrap-anywhere text-foreground">{label}</div>
        <dl className="space-y-1 text-xs">
          {details.map(([k, v]) => (
            <div key={k} className="flex items-start justify-between gap-4">
              <dt className="max-w-1/2 shrink-0 wrap-anywhere text-muted-foreground">{k}</dt>
              <dd className="text-right break-all text-foreground tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        {ranking && ranking.rows.length > 0 && (
          <div className="mt-3 space-y-1.5 border-t pt-2 text-xs">
            <strong>{ranking.label}</strong>
            {ranking.rows.map(({ pid, name, value }) => (
              <div className="grid grid-cols-[4rem_1fr_auto] gap-2 tabular-nums" key={pid}>
                <span className="text-muted-foreground">{pid}</span>
                <span className="truncate">{name}</span>
                <span>{value}</span>
              </div>
            ))}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

export function HostStatusCard({
  snap,
  cpuPct,
  memPct,
  loadPct,
  dark,
  onSelect,
}: {
  snap?: OverviewSnapshot;
  cpuPct?: number;
  memPct?: number;
  loadPct?: number;
  dark: boolean;
  onSelect: (tab: ChartTab) => void;
}) {
  const { t } = useI18n();
  const disks = snap?.disks ?? [];
  const [mount, setMount] = useState('/');
  const disk = disks.find((d) => d.path === mount) ?? disks.find((d) => d.path === '/') ?? disks[0];

  return (
    <Card>
      <CardHeader className="gap-y-1 pb-1.5">
        <CardTitle>{t('dash.hostStatus')}</CardTitle>
        {disks.length > 1 && (
          <NativeSelect
            size="sm"
            wrapperClassName="ml-auto w-auto max-w-[50%]"
            aria-label={t('dash.detail.mount')}
            value={disk.path}
            onChange={(event) => setMount(event.target.value)}
          >
            {disks.map((item) => (
              <NativeSelectOption key={item.path} value={item.path}>
                {item.path}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CircularRingGauge
          label={t('dash.load')}
          percent={loadPct}
          onSelect={() => onSelect('load')}
          subtext={
            loadPct === undefined ? '—' : loadPct > 80 ? t('dash.loadBusy') : t('dash.loadSmooth')
          }
          color={(loadPct ?? 0) > 80 ? 'var(--warning)' : 'var(--metric-load)'}
          details={
            snap
              ? [
                  [t('dash.detail.load1'), formatDecimal(snap.load.load1)],
                  [t('dash.detail.load5'), formatDecimal(snap.load.load5)],
                  [t('dash.detail.load15'), formatDecimal(snap.load.load15)],
                  [t('dash.detail.cores'), String(snap.cpu.cores)],
                ]
              : undefined
          }
        />
        <CircularRingGauge
          label={t('dash.cpu')}
          percent={cpuPct}
          onSelect={() => onSelect('cpuMem')}
          ranking={{
            label: t('mon.topCpu'),
            rows: (snap?.top_cpu ?? [])
              .slice(0, 5)
              .map((p) => ({ ...p, value: formatPercent(p.cpu) })),
          }}
          subtext={snap ? `${snap.cpu.cores} ${t('dash.cores')}` : '—'}
          color={dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT}
          details={
            snap
              ? [
                  [t('dash.detail.model'), snap.cpu.model_name],
                  [t('dash.detail.cores'), String(snap.cpu.cores)],
                  [t('dash.detail.usage'), cpuPct === undefined ? '—' : formatPercent(cpuPct)],
                ]
              : undefined
          }
        />
        <CircularRingGauge
          label={t('dash.memory')}
          percent={memPct}
          onSelect={() => onSelect('cpuMem')}
          ranking={{
            label: t('mon.topMemory'),
            rows: (snap?.top_memory ?? [])
              .slice(0, 5)
              .map((p) => ({ ...p, value: formatBytes(p.rss) })),
          }}
          subtext={
            snap
              ? `${formatBytes(snap.memory.used, 1)} / ${formatBytes(snap.memory.total, 1)}`
              : '—'
          }
          color={
            (memPct ?? 0) > 85
              ? 'var(--destructive)'
              : dark
                ? MEMORY_COLOR_DARK
                : MEMORY_COLOR_LIGHT
          }
          details={
            snap
              ? [
                  [t('dash.detail.used'), formatBytes(snap.memory.used)],
                  [t('dash.detail.available'), formatBytes(snap.memory.available)],
                  [t('dash.detail.total'), formatBytes(snap.memory.total)],
                  [
                    t('dash.detail.swap'),
                    snap.swap && snap.swap.total > 0
                      ? `${formatBytes(snap.swap.used)} / ${formatBytes(snap.swap.total)}`
                      : '—',
                  ],
                ]
              : undefined
          }
        />
        <CircularRingGauge
          label={disk ? `${t('dash.disk')} ${disk.path}` : t('dash.disk')}
          onSelect={() => onSelect('disk')}
          percent={disk?.percent}
          subtext={disk ? `${formatBytes(disk.used, 1)} / ${formatBytes(disk.size, 1)}` : '—'}
          color={(disk?.percent ?? 0) > 85 ? 'var(--warning)' : 'var(--metric-disk)'}
          details={
            disk
              ? [
                  [t('dash.detail.mount'), disk.path],
                  [t('dash.detail.device'), disk.device || '—'],
                  [t('dash.detail.fs'), disk.fs_type || '—'],
                  [
                    t('mon.inodes'),
                    disk.inodes
                      ? disk.inodes.map((n) => n.toLocaleString()).join(' / ') +
                        ' · ' +
                        formatPercent((100 * disk.inodes[0]) / disk.inodes[1])
                      : '—',
                  ],
                  [t('dash.detail.used'), formatBytes(disk.used)],
                  [t('dash.detail.available'), formatBytes(disk.free)],
                  [t('dash.detail.total'), formatBytes(disk.size)],
                  ...disks
                    .filter((d) => d.path !== disk.path)
                    .slice(0, 2)
                    .map((d): [string, string] => [
                      d.path,
                      `${formatBytes(d.used, 1)} / ${formatBytes(d.size, 1)}`,
                    ]),
                ]
              : undefined
          }
        />
      </CardContent>
    </Card>
  );
}
