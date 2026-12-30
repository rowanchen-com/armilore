import { BellRinging, CaretRight as ChevronRight } from '@phosphor-icons/react';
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
  type ChartTab,
} from '@/lib/monitor/metrics';
import type { OverviewSnapshot } from './types';

function ResourceMeter({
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
  const meter = (
    <button type="button" className="resource-meter" onClick={onSelect}>
      <span className="flex w-full min-w-0 items-baseline gap-2">
        <span className="truncate text-sm font-medium" title={label}>
          {label}
        </span>
        <span className="ml-auto truncate text-xs text-muted-foreground">{subtext}</span>
        <strong className="w-[4.75em] shrink-0 text-right font-semibold">
          {percent === undefined ? '—' : formatPercent(percent, 1)}
        </strong>
      </span>
      <span aria-hidden className="meter-track">
        <span style={{ backgroundColor: color, width: `${clamped}%` }} />
      </span>
    </button>
  );
  if (!details?.length) return meter;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{meter}</TooltipTrigger>
      <TooltipContent
        side="left"
        align="center"
        sideOffset={8}
        className="w-max max-w-[320px] rounded-md border bg-popover p-3 text-popover-foreground shadow-lg"
      >
        <div className="mb-1.5 font-semibold text-foreground">{label}</div>
        <dl className="space-y-1 text-xs">
          {details.map(([k, v]) => (
            <div key={k} className="flex items-start justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{k}</dt>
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
  openAlerts,
  snap,
  cpuPct,
  memPct,
  loadPct,
  dark,
  onSelect,
}: {
  openAlerts: number;
  snap?: OverviewSnapshot;
  cpuPct?: number;
  memPct?: number;
  loadPct?: number;
  dark: boolean;
  onSelect: (tab: ChartTab) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();

  return (
    <Card className="overview-resources">
      <CardHeader>
        <CardTitle>
          {t('dash.hostStatus')}
          {openAlerts > 0 && (
            <button
              type="button"
              onClick={() => navigate('/monitor?tab=alerts&status=open')}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/10"
              aria-label={t('mon.openCount', { n: openAlerts })}
              title={t('mon.openCount', { n: openAlerts })}
            >
              <BellRinging className="size-3.5" />
              <span className="tabular-nums">{openAlerts}</span>
            </button>
          )}
        </CardTitle>
        <button type="button" onClick={() => navigate('/monitor')} className="overview-action">
          <span>{t('nav.monitor')}</span>
          <ChevronRight weight="bold" className="size-3" />
        </button>
      </CardHeader>
      <CardContent>
        <div className="meter-list">
          <ResourceMeter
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
          <ResourceMeter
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
          <ResourceMeter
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
          {(snap?.disks || []).slice(0, 2).map((d) => (
            <ResourceMeter
              key={d.path}
              label={d.path === '/' ? `${t('dash.disk')} /` : d.path}
              onSelect={() => onSelect('disk')}
              percent={d.percent}
              subtext={`${formatBytes(d.used, 1)} / ${formatBytes(d.size, 1)}`}
              color={d.percent > 85 ? 'var(--warning)' : 'var(--metric-disk)'}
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
