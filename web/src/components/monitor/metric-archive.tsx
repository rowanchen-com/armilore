import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowsClockwise, DownloadSimple } from '@phosphor-icons/react';
import { MetricPlot } from '@/components/common/metric-plot';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTheme } from '@/hooks/use-theme';
import { agentCall, type AgentTarget } from '@/lib/agent-target';
import { formatDecimal, formatPercent, formatSpeed, formatTimestamp } from '@/lib/format';
import {
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  deviceRate,
  deviceQuery,
  historyPoints,
  plots,
  presets,
  type Mode,
  type Archive,
  type Device,
  type DeviceRates,
} from '@/lib/monitor/metrics';

type Selection = { minutes: number } | { start: number; end: number };
const localTime = (seconds: number) => formatTimestamp(seconds).slice(0, 16).replace(' ', 'T');
const unix = (value: string) => Date.parse(value) / 1000;

function plotsFor({ device }: Archive) {
  return device ? plots.filter(({ tab }) => tab === device.kind) : plots;
}

function exportArchive(report: Archive, node?: AgentTarget, json = false) {
  const keys = plotsFor(report).flatMap(({ fields }) => fields.map(([field]) => field));
  const names = keys.map(
    (key) =>
      key + (key === 'load' ? '' : key === 'cpu' || key === 'memory' ? '_pct' : '_bytes_per_sec'),
  );
  const lines = [
    [
      'start_utc',
      'end_utc',
      'observed_minutes',
      ...names.map((k) => k + '_avg'),
      ...names.map((k) => k + '_peak'),
    ].join(','),
    ...report.samples.map(({ mean, peak, count }) =>
      [
        new Date(mean.time * 1000).toISOString(),
        new Date(Math.min(mean.time + report.step, report.end) * 1000).toISOString(),
        count,
        ...keys.map((k) => (mean[k] === undefined ? '' : Number(mean[k].toFixed(4)))),
        ...keys.map((k) => (peak[k] === undefined ? '' : Number(peak[k].toFixed(4)))),
      ].join(','),
    ),
  ];
  const url = URL.createObjectURL(
    json
      ? new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
      : new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  const source = report.device
    ? report.device.kind + '-' + report.device.name.replace(/[^a-z0-9_.-]/gi, '_') + '-'
    : '';
  link.download = `armilore-monitor-${node ? 'node-' + node.id + '-' : ''}${source}${report.start}-${report.end}.${json ? 'json' : 'csv'}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ArchivePlots({ report, mode }: { report: Archive; mode: Mode }) {
  const { t } = useI18n();
  const { dark } = useTheme();
  const { samples, start, end, step } = report;
  const coverage = samples.reduce((sum, b) => sum + b.count, 0);
  const colors = [
    dark ? CPU_COLOR_DARK : CPU_COLOR_LIGHT,
    dark ? MEMORY_COLOR_DARK : MEMORY_COLOR_LIGHT,
  ];
  const history = useMemo(() => historyPoints(report, mode), [report, mode]);

  return (
    <>
      <p className="text-xs text-muted-foreground tabular-nums">
        {formatTimestamp(start)} – {formatTimestamp(end)} ·{' '}
        {t('mon.coverage', { seen: coverage, total: (end - start) / 60, step: step / 60 })}
      </p>
      {!coverage ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t('mon.noSamples')}</p>
      ) : (
        <div className={report.device ? 'grid min-w-0 gap-3' : 'grid min-w-0 gap-3 lg:grid-cols-2'}>
          {plotsFor(report).map(({ tab, label, fields }) => {
            const format =
              tab === 'cpuMem' ? formatPercent : tab === 'load' ? formatDecimal : formatSpeed;
            return (
              <section key={tab} className="flex min-w-0 flex-col rounded-lg border px-3 py-3">
                <h3 className="mb-2 text-sm font-medium wrap-anywhere">
                  {t(label)}
                  {report.device && ' · ' + report.device.name}
                </h3>
                <div className="flex min-h-9 flex-wrap items-start gap-x-5 gap-y-1">
                  {fields.map(([metric, key], index) => {
                    const average =
                      samples.reduce((sum, b) => sum + Number(b.mean[metric]) * b.count, 0) /
                      coverage;
                    const peak = Math.max(...samples.map((b) => Number(b.peak[metric])));
                    return (
                      <div
                        key={metric}
                        className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums"
                      >
                        <span className="flex items-center gap-1.5">
                          <span
                            className="size-2 rounded-full"
                            style={{ backgroundColor: colors[index] }}
                          />
                          {t(key)}
                        </span>
                        <span className="text-muted-foreground">
                          {t('mon.mean')}{' '}
                          <strong className="font-medium text-foreground">{format(average)}</strong>
                        </span>
                        <span className="text-muted-foreground">
                          {t('mon.peak')}{' '}
                          <strong className="font-medium text-foreground">{format(peak)}</strong>
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="relative mt-auto h-40">
                  <MetricPlot
                    chartTab={tab}
                    dark={dark}
                    history={history}
                    range={end - start >= 86400 ? '7d' : '1h'}
                  />
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

function LiveRates({ device, rates }: { device: Device; rates?: DeviceRates }) {
  const { t } = useI18n();
  const rate = deviceRate(rates, device.kind, device.name);
  if (!rate || !rates) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
      <span className="text-muted-foreground">
        {t('mon.live')} · {formatTimestamp(rates.time)}
      </span>
      {plots
        .find(({ tab }) => tab === device.kind)
        ?.fields.map(([metric, label], i) => (
          <span key={metric}>
            {t(label)}{' '}
            <strong className="font-medium">
              {formatSpeed(i === 0 ? rate.input : rate.output)}
            </strong>
          </span>
        ))}
    </div>
  );
}

export function MetricArchive({
  rates,
  node,
  autoRefresh,
  defaults,
}: {
  defaults?: { network: string; disk: string };
  rates?: DeviceRates;
  node?: AgentTarget;
  autoRefresh: boolean;
}) {
  const { t } = useI18n();
  const [selection, select] = useState<Selection>({ minutes: 15 });
  const [mode, setMode] = useState<Mode>('mean');
  const [custom, setCustom] = useState<{ start: string; end: string }>();
  const [loaded, setLoaded] = useState<{ path: string; report?: Archive }>();
  const [endLimit, setEndLimit] = useState(() => Math.floor(Date.now() / 60000) * 60);
  const [selected, setTarget] = useState<Device | null>();
  const target = useMemo(
    () =>
      selected === undefined
        ? defaults?.network
          ? { kind: 'network' as const, name: defaults.network }
          : defaults?.disk
            ? { kind: 'disk' as const, name: defaults.disk }
            : undefined
        : (selected ?? undefined),
    [selected, defaults],
  );
  const choices = useMemo(() => {
    const devices = new Map<string, Device>();
    for (const item of loaded?.report?.devices ?? []) devices.set(deviceQuery(item), item);
    for (const kind of ['network', 'disk'] as const) {
      for (const name of Object.keys(rates?.[kind] ?? {})) {
        const item = { kind, name };
        devices.set(deviceQuery(item), item);
      }
    }
    if (target) devices.set(deviceQuery(target), target);
    return devices;
  }, [loaded?.report?.devices, rates, target]);
  const rolling = 'minutes' in selection;
  const query = useMemo(
    () => ({
      ...selection,
      ...(target && { kind: target.kind, device: target.name }),
    }),
    [selection, target],
  );
  const path =
    '/monitor/history?' +
    new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
  const key = node ? 'agent:' + node.id + ':' + node.binding + ':' + path : path;
  const readHistory = useCallback(
    async (read: PollFetcher, signal: AbortSignal) => {
      const report = node
        ? await agentCall<({ available: true } & Archive) | { available: false }>(
            node,
            'telemetry.history',
            query,
            true,
            signal,
          )
        : await read<Archive>(path);
      signal.throwIfAborted();
      if (!('samples' in report)) {
        setLoaded({ path: key });
        return;
      }
      if (node) setCachedResponse(key, report);
      setLoaded({ path: key, report });
      setEndLimit(report.now);
    },
    [path, key, query, node],
  );
  const missing = loaded?.path === key && !loaded.report;
  const { loading, loadError, refresh } = usePolling(readHistory, {
    // Historical buckets update by the minute, independently of the live snapshot rate.
    pollMs: autoRefresh && rolling && !custom && !missing ? 60000 : 0,
    delayMs: 0,
  });
  const report = loaded?.path === key ? loaded.report : getCachedResponse<Archive>(key);
  const editing = !!custom;
  useEffect(() => {
    // A fixed query stops polling, but the host's rolling 30-day bounds keep moving.
    if (!editing) return;
    const start = Date.now();
    const serverMinute = loaded?.report?.now ?? Math.floor(start / 60000) * 60;
    const id = window.setInterval(() => {
      setEndLimit(serverMinute + Math.floor((Date.now() - start) / 60000) * 60);
    }, 60000);
    return () => window.clearInterval(id);
  }, [editing, loaded]);
  const modified =
    custom &&
    (custom.start !== localTime(report?.start ?? 0) || custom.end !== localTime(report?.end ?? 0));
  const min = localTime(endLimit - 30 * 86400);
  const max = localTime(endLimit);
  const invalid =
    custom &&
    !(
      unix(custom.start) >= endLimit - 30 * 86400 &&
      unix(custom.start) < unix(custom.end) &&
      unix(custom.end) <= endLimit &&
      localTime(unix(custom.start)) === custom.start &&
      localTime(unix(custom.end)) === custom.end
    );
  if (missing && !loadError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t('mon.history')}</CardTitle>
          <Button size="sm" variant="outline" onClick={refresh} disabled={loading}>
            {t('common.refresh')}
          </Button>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">{t('agx.panelMissing')}</CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle>{t('mon.history')}</CardTitle>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <NativeSelect
            wrapperClassName="w-auto max-w-52"
            size="sm"
            aria-label={t('mon.source')}
            value={target ? deviceQuery(target) : ''}
            onChange={(e) => setTarget(choices.get(e.target.value) ?? null)}
          >
            <NativeSelectOption value="">{t('mon.hostTotal')}</NativeSelectOption>
            {Array.from(choices, ([value, { kind, name }]) => (
              <NativeSelectOption key={value} value={value}>
                {t(kind === 'network' ? 'mon.interface' : 'mon.device')} · {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            wrapperClassName="w-auto max-w-full"
            aria-label={t('mon.window')}
            size="sm"
            value={custom || !rolling ? 'custom' : String(selection.minutes)}
            onChange={(e) => {
              if (e.target.value === 'custom') {
                setCustom({
                  start: localTime(
                    report?.start ??
                      (rolling ? endLimit - selection.minutes * 60 : selection.start),
                  ),
                  end: localTime(report?.end ?? (rolling ? endLimit : selection.end)),
                });
              } else {
                setCustom(undefined);
                const minutes = Number(e.target.value);
                if (rolling && selection.minutes === minutes) refresh();
                else select({ minutes });
              }
            }}
          >
            {presets.map(([m, name]) => (
              <NativeSelectOption key={m} value={m}>
                {name}
              </NativeSelectOption>
            ))}
            <NativeSelectOption value="custom">{t('mon.custom')}</NativeSelectOption>
          </NativeSelect>
          <NativeSelect
            wrapperClassName="w-auto max-w-full"
            size="sm"
            aria-label={t('mon.metric')}
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
          >
            <NativeSelectOption value="mean">{t('mon.mean')}</NativeSelectOption>
            <NativeSelectOption value="peak">{t('mon.peak')}</NativeSelectOption>
          </NativeSelect>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || !!modified || !report?.samples.length || !!loadError}
            onClick={() => report && exportArchive(report, node)}
          >
            <DownloadSimple className="size-4" />
            {t('mon.csv')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || !!modified || !report?.samples.length || !!loadError}
            onClick={() => report && exportArchive(report, node, true)}
          >
            <DownloadSimple /> JSON
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            onClick={refresh}
            disabled={loading}
            aria-label={t('common.refresh')}
            title={t('common.refresh')}
          >
            <ArrowsClockwise className={loading ? 'size-4 motion-safe:animate-spin' : 'size-4'} />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {custom && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (invalid) return;
              const start = unix(custom.start);
              const end = unix(custom.end);
              if (!rolling && selection.start === start && selection.end === end) refresh();
              else select({ start, end });
            }}
          >
            <label className="grid min-w-0 gap-1 text-xs">
              {t('mon.start')}
              <Input
                type="datetime-local"
                min={min}
                max={max}
                value={custom.start}
                required
                onChange={(e) => setCustom({ ...custom, start: e.target.value })}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-xs">
              {t('mon.end')}
              <Input
                type="datetime-local"
                min={min}
                max={max}
                value={custom.end}
                required
                onChange={(e) => setCustom({ ...custom, end: e.target.value })}
              />
            </label>
            <Button type="submit" disabled={!!invalid || loading}>
              {t('mon.apply')}
            </Button>
            {invalid && (
              <p role="alert" className="text-sm text-destructive">
                {t('mon.invalidRange')}
              </p>
            )}
          </form>
        )}
        {target && !node && <LiveRates device={target} rates={rates} />}
        {loadError && (
          <p role="alert" className="text-sm text-destructive">
            {loadError}
          </p>
        )}
        {report ? (
          <ArchivePlots report={report} mode={mode} />
        ) : (
          !loadError && (
            <p role="status" className="py-8 text-center text-muted-foreground">
              {t('common.loading')}
            </p>
          )
        )}
      </CardContent>
    </Card>
  );
}
