import { useMemo } from 'react';
import { ChartBar } from '@phosphor-icons/react';

import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

interface Props {
  lines: string[];
}
interface Entry {
  ip: string;
  path: string;
  status: number;
  bytes: number;
}

const ACCESS_LINE =
  /^(\S+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"\S+\s+([^\s"]+)(?:\s+HTTP\/[^"]+)?"\s+(\d{3})\s+(\S+)/;

function parse(line: string): Entry | null {
  const match = ACCESS_LINE.exec(line);
  if (!match) return null;
  const raw =
    match[2].startsWith('http://') || match[2].startsWith('https://')
      ? (() => {
          try {
            return new URL(match[2]).pathname || '/';
          } catch {
            return null;
          }
        })()
      : match[2].split('?', 1)[0];
  const status = Number(match[3]);
  if (!raw || !/^\/?\S{1,160}$/.test(raw) || !Number.isInteger(status)) return null;
  const bytes = match[4] === '-' ? 0 : Number(match[4]);
  return { ip: match[1], path: raw, status, bytes: Number.isFinite(bytes) ? bytes : 0 };
}

function top(values: string[], limit = 3) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

export function AccessLogSummary({ lines }: Props) {
  const { t } = useI18n();
  const summary = useMemo(() => {
    const entries = lines.map(parse).filter((entry): entry is Entry => !!entry);
    return {
      total: lines.length,
      parsed: entries.length,
      statuses: top(
        entries.map((entry) => String(entry.status)),
        5,
      ),
      clients: top(entries.map((entry) => entry.ip)),
      paths: top(entries.map((entry) => entry.path)),
      bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
      errors: entries.filter((entry) => entry.status >= 500).length,
      limited: entries.filter((entry) => entry.status === 429).length,
    };
  }, [lines]);
  if (!summary.total) return null;
  const groups = [
    [t('logs.accessStatuses'), summary.statuses],
    [t('logs.accessTopPaths'), summary.paths],
    [t('logs.accessTopClients'), summary.clients],
  ] as const;
  return (
    <details className="rounded-xl border border-border bg-card text-sm shadow-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 font-medium [&::-webkit-details-marker]:hidden">
        <ChartBar className="size-4 text-primary" />
        {t('logs.accessSummary')}
        <span className="ms-auto text-xs font-normal text-muted-foreground">
          {summary.parsed}/{summary.total} {t('logs.accessParsed')}
        </span>
      </summary>
      <div className="grid gap-3 border-t border-border px-3 py-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label={t('logs.accessBytes')} value={formatBytes(summary.bytes)} />
        <Metric
          label={t('logs.accessServerErrors')}
          value={String(summary.errors)}
          danger={summary.errors > 0}
        />
        <Metric
          label={t('logs.accessRateLimited')}
          value={String(summary.limited)}
          danger={summary.limited > 0}
        />
        {groups.map(([label, values]) => (
          <div key={label} className="min-w-0">
            <div className="mb-1 text-xs text-muted-foreground">{label}</div>
            {values.length ? (
              values.map(([key, count]) => (
                <div key={key} className="flex min-w-0 justify-between gap-2 text-xs">
                  <span className="truncate font-mono" title={key}>
                    {key}
                  </span>
                  <span className="shrink-0 text-muted-foreground">{count}</span>
                </div>
              ))
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

function Metric({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn('mt-1 font-semibold tabular-nums', danger && 'text-destructive')}>
        {value}
      </div>
    </div>
  );
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}
