import { useCallback, useMemo, useState } from 'react';
import { MetricPlot } from '@/components/common/metric-plot';
import { RefreshButton } from '@/components/common/refresh-button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsContent, TabsTrigger } from '@/components/ui/tabs';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/hooks/use-i18n';
import {
  conditionLabel,
  eventsPath,
  healthMetric,
  unit,
  measure,
  type AlertEvent,
} from '@/lib/monitor/alerts';
import {
  historyPoints,
  plots,
  CPU_COLOR_DARK,
  CPU_COLOR_LIGHT,
  MEMORY_COLOR_DARK,
  MEMORY_COLOR_LIGHT,
  type MetricWindow,
  type ChartTab,
} from '@/lib/monitor/metrics';
import { formatTimestamp } from '@/lib/format';

interface Evidence {
  trace: { count: number; points: [number, number][] } | null;
  time: number;
  archive?: MetricWindow;
}

function MinuteContext({
  report,
  tab,
  time,
}: {
  report: MetricWindow;
  tab: ChartTab;
  time: number;
}) {
  const { t } = useI18n();
  const { dark } = useTheme();
  const colors = dark ? [CPU_COLOR_DARK, MEMORY_COLOR_DARK] : [CPU_COLOR_LIGHT, MEMORY_COLOR_LIGHT];
  const history = useMemo(() => historyPoints(report, 'mean'), [report]);
  const minute = Math.floor(time / 60) * 60;
  const included = minute >= report.start && minute < report.end;
  return (
    <section className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="text-sm font-medium">{t('mon.nearby')}</h3>
        {plots
          .find((p) => p.tab === tab)
          ?.fields.map(([key, label], i) => (
            <span key={key} className="flex items-center gap-1.5 text-xs">
              <span className="size-2 rounded-full" style={{ backgroundColor: colors[i] }} />
              {t(label)}
            </span>
          ))}
      </div>
      {report.samples.length ? (
        <div className="relative h-40">
          <MetricPlot
            dark={dark}
            chartTab={tab}
            history={history}
            markTime={included ? minute : undefined}
          />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t(
          !report.samples.length
            ? 'mon.noSamples'
            : included
              ? 'mon.minuteHint'
              : 'mon.awaitMinute',
        )}
      </p>
    </section>
  );
}

function Samples({ item, recovery }: { item: AlertEvent; recovery: boolean }) {
  const { t } = useI18n();
  const [data, setData] = useState<Evidence>();
  const load = useCallback(
    async (read: PollFetcher) => {
      setData(await read<Evidence>(eventsPath + '/' + item.id + '/evidence?recovery=' + recovery));
    },
    [item.id, recovery],
  );
  const updating = data?.archive && data.archive.end < Math.floor(data.time / 60) * 60 + 960;
  const { loading, loadError, refresh } = usePolling(load, {
    delayMs: 0,
    pollMs: updating ? 60000 : 0,
  });
  const trace = data?.trace;
  const points = trace?.points ?? [];
  const max = Math.max(...points.map(([, v]) => v), item.threshold, 1e-9);
  return (
    <div className="min-w-0 space-y-3 tabular-nums">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="font-medium text-sm">
            {formatTimestamp(recovery ? item.resolved_at! : item.raised_at)} ·{' '}
            {measure(item.metric, recovery ? item.resolved_value! : item.value, t)}
          </div>
          {data && (
            <div className="text-xs text-muted-foreground">
              {trace
                ? t('mon.traceCount', { count: trace.count, shown: points.length })
                : t('mon.noTrace')}
            </div>
          )}
        </div>
        <RefreshButton loading={loading} onClick={refresh} />
      </div>
      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      ) : !data ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : null}
      {points.length > 0 && (
        <ol className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
          {points
            .slice()
            .reverse()
            .map(([time, value]) => (
              <li key={time} className="flex items-center gap-3 text-xs">
                <time className="text-muted-foreground">{formatTimestamp(time)}</time>
                {!healthMetric(item.metric) && unit(item.metric) !== 'days' && (
                  <span className="relative h-1.5 min-w-6 flex-1 rounded bg-muted" aria-hidden>
                    <span
                      className={
                        recovery
                          ? 'block h-full rounded bg-success'
                          : 'block h-full rounded bg-destructive'
                      }
                      style={{ width: (100 * value) / max + '%' }}
                    />
                    <span
                      className="absolute -top-0.5 h-2.5 w-px bg-foreground"
                      style={{ left: (100 * item.threshold) / max + '%' }}
                    />
                  </span>
                )}
                <span className="ml-auto min-w-20 text-right">
                  {measure(item.metric, value, t)}
                </span>
              </li>
            ))}
        </ol>
      )}
      {data?.archive && (
        <MinuteContext
          report={data.archive}
          tab={data.archive.device?.kind ?? (item.metric === 'load1' ? 'load' : 'cpuMem')}
          time={data.time}
        />
      )}
    </div>
  );
}

export function AlertEvidence({ item, close }: { item: AlertEvent; close: () => void }) {
  const { t } = useI18n();
  const recovered =
    item.reason === 'recovered' && item.resolved_at !== null && item.resolved_value !== null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t('mon.evidence')} · #{item.id}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">{conditionLabel(item, t)}</DialogDescription>
        </DialogHeader>
        {recovered ? (
          <Tabs defaultValue="trigger">
            <TabsList aria-label={t('mon.evidence')}>
              <TabsTrigger value="trigger">{t('mon.atTrigger')}</TabsTrigger>
              <TabsTrigger value="recovery">{t('mon.atRecovery')}</TabsTrigger>
            </TabsList>
            <TabsContent value="trigger">
              <Samples item={item} recovery={false} />
            </TabsContent>
            <TabsContent value="recovery">
              <Samples item={item} recovery />
            </TabsContent>
          </Tabs>
        ) : (
          <Samples item={item} recovery={false} />
        )}
      </DialogContent>
    </Dialog>
  );
}
