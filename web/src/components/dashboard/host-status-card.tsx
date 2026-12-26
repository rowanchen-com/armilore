import { CaretRight as ChevronRight } from '@phosphor-icons/react';
import { useNavigate } from 'react-router';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatDecimal, formatPercent } from '@/lib/format';
import {
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  type OverviewSnapshot,
} from './types';

function StatusRing({
  label,
  percent,
  subtext,
  color,
  details,
  ranking,
}: {
  label: string;
  percent: number;
  subtext: string;
  color: string;
  ranking?: { label: string; rows: { pid: number; name: string; value: string }[] };
  details?: [string, string][];
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 42;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);

  const ring = (
    <div
      tabIndex={0}
      className="flex flex-col items-center gap-2 rounded-md p-1.5 transition-colors hover:bg-muted/70"
    >
      <div className="text-center text-xs font-medium text-subtle-foreground">{label}</div>
      <div className="relative size-[clamp(var(--gauge-size),11dvh,11rem)]">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90">
          <circle cx="50" cy="50" r={r} fill="none" strokeWidth="6.5" className="stroke-border" />
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="6.5"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            style={{ transition: 'stroke-dashoffset 400ms ease' }}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
            {formatPercent(clamped)}
          </span>
        </div>
      </div>
      <div className="text-center font-mono text-xs leading-snug text-muted-foreground tabular-nums">
        {subtext}
      </div>
    </div>
  );

  if (!details || details.length === 0) return ring;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{ring}</TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="center"
        sideOffset={8}
        className="w-max max-w-[320px] rounded-md border bg-popover p-3 text-popover-foreground shadow-lg"
      >
        <div className="mb-1.5 font-semibold text-foreground">{label}</div>
        <dl className="space-y-1 text-xs">
          {details.map(([k, v]) => (
            <div key={k} className="flex items-start justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{k}</dt>
              <dd className="text-right font-mono break-all text-foreground tabular-nums">{v}</dd>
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
}: {
  snap?: OverviewSnapshot;
  cpuPct: number;
  memPct: number;
  loadPct: number;
  dark: boolean;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();

  return (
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
        <button
          type="button"
          onClick={() => navigate('/monitor')}
          className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-subtle-foreground hover:text-primary"
        >
          <span>{t('nav.monitor')}</span>
          <ChevronRight weight="bold" className="size-3" />
        </button>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
          <StatusRing
            label={t('dash.load')}
            percent={loadPct}
            subtext={loadPct > 80 ? t('dash.loadBusy') : t('dash.loadSmooth')}
            color={loadPct > 80 ? '#f59e0b' : '#10b981'}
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
          <StatusRing
            label={t('dash.cpu')}
            percent={cpuPct}
            ranking={{
              label: t('mon.topCpu'),
              rows: (snap?.top_cpu ?? [])
                .slice(0, 5)
                .map((p) => ({ ...p, value: formatPercent(p.cpu) })),
            }}
            subtext={`${snap?.cpu.cores ?? 0} ${t('dash.cores')}`}
            color={dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT}
            details={
              snap
                ? [
                    [t('dash.detail.model'), snap.cpu.model_name],
                    [t('dash.detail.cores'), String(snap.cpu.cores)],
                    [t('dash.detail.usage'), formatPercent(cpuPct)],
                  ]
                : undefined
            }
          />
          <StatusRing
            label={t('dash.memory')}
            percent={memPct}
            ranking={{
              label: t('mon.topMemory'),
              rows: (snap?.top_memory ?? [])
                .slice(0, 5)
                .map((p) => ({ ...p, value: formatBytes(p.rss) })),
            }}
            subtext={
              snap
                ? `${formatBytes(snap.memory.used, 2)} / ${formatBytes(snap.memory.total, 2)}`
                : '—'
            }
            color={memPct > 85 ? '#e5534b' : dark ? '#38bdf8' : '#0ea5e9'}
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
          {(snap?.disks || []).slice(0, 2).map((d) => (
            <StatusRing
              key={d.path}
              label={d.path}
              percent={d.percent}
              subtext={`${formatBytes(d.used, 2)} / ${formatBytes(d.size, 2)}`}
              color={d.percent > 85 ? '#d99b26' : dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT}
              details={[
                [t('dash.detail.mount'), d.path],
                [t('dash.detail.device'), d.device || '—'],
                [t('dash.detail.fs'), d.fs_type || '—'],
                [t('dash.detail.used'), formatBytes(d.used)],
                [t('dash.detail.available'), formatBytes(d.free)],
                [t('dash.detail.total'), formatBytes(d.size)],
              ]}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
