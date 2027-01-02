import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { useCallback, useState } from 'react';
import { XCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { useSearchParams } from 'react-router';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

import { AsyncButton } from '@/components/common/async-button';
import { AutoRefreshSelect } from '@/components/common/auto-refresh-select';
import { RefreshButton } from '@/components/common/refresh-button';
import { useRefreshSeconds } from '@/hooks/use-refresh-preferences';
import { AlertCenter } from '@/components/monitor/alert-center';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { RecordingDialog, type Recording } from '@/components/monitor/recording-dialog';
import { useRequestReview } from '@/hooks/use-request-review';
import { DialogPresence } from '@/components/ui/dialog';
import { MetricArchive } from '@/components/monitor/metric-archive';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatPercent } from '@/lib/format';
import { getCachedResponse } from '@/lib/query-cache';

import type { DeviceRates } from '@/lib/monitor/metrics';

interface ProcessRow {
  started?: number;
  pid: number;
  name: string;
  cpu: number;
  rss: number;
  can_terminate: boolean;
}

const rankings = [
  { source: 'top_cpu', title: 'mon.topCpu', columns: ['cpu', 'rss'] },
  { source: 'top_memory', title: 'mon.topMemory', columns: ['rss', 'cpu'] },
] as const;

interface SystemSnap {
  io: DeviceRates;
  disks: { path: string }[];
  networks: { name: string }[];
  cpu: { model_name: string; cores: number; per_core: number[] };
  top_cpu: ProcessRow[];
  top_memory: ProcessRow[];
}

export function MonitorPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [edit, setEdit] = useState<Recording>();
  const [revision, setRevision] = useState(0);
  const policy = useRequestReview<Recording>('/monitor/recording', true);
  const [params, setParams] = useSearchParams();
  const [seconds, setSeconds] = useRefreshSeconds('monitor', 5);
  const alerts =
    usePanelTab('monitor', params.get('tab'), ['metrics', 'alerts'], 'metrics') === 'alerts';
  const [snap, setSnap] = useState<SystemSnap | null>(
    () => getCachedResponse<SystemSnap>('/system/info') ?? null,
  );
  const loadSnap = useCallback(async (read: PollFetcher) => {
    setSnap(await read<SystemSnap>('/system/info'));
  }, []);
  const snapshot = usePolling(loadSnap, {
    trackProgress: true,
    // The alert form needs the device list once, not live process rankings.
    pollMs: seconds * 1000,
    paused: alerts,
    delayMs: 0,
    refreshKey: Number(alerts),
  });
  const errorNotice = ({ loadError, refresh }: typeof snapshot) =>
    loadError && (
      <div role="alert" className="text-sm text-destructive">
        {loadError}
        <Button variant="link" size="sm" onClick={refresh}>
          {t('common.refresh')}
        </Button>
      </div>
    );

  async function killProcess(pid: number, started?: number) {
    if (!isAdmin) return;
    try {
      await api.post('/system/processes/kill', { pid, started });
      toast.success(t('mon.killed', { pid }));
      snapshot.refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Tabs
      className="gap-grid"
      value={alerts ? 'alerts' : 'metrics'}
      onValueChange={(key) => {
        const next = new URLSearchParams(params);
        next.set('tab', key);
        setParams(next, { replace: true });
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList aria-label={t('nav.monitor')}>
          <TabsTrigger value="metrics">{t('nav.monitor')}</TabsTrigger>
          <TabsTrigger value="alerts">{t('mon.alerts')}</TabsTrigger>
        </TabsList>
        {!alerts && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {isAdmin && (
              <Button
                size="sm"
                variant="outline"
                title={policy.error}
                disabled={policy.loading}
                onClick={() => (policy.review ? setEdit(policy.review) : policy.refresh())}
              >
                {t('mon.recording')}
              </Button>
            )}
            {policy.review?.enabled === false && (
              <span className="text-muted-foreground">
                {t('mon.collect')} · {t('common.disabled')}
              </span>
            )}
            <span>{t('logs.autoRefresh')}</span>
            <AutoRefreshSelect value={seconds} onChange={setSeconds} />
            <RefreshButton loading={snapshot.loading} onClick={snapshot.refresh} />
          </div>
        )}
      </div>
      <TabsContent value="metrics" className="min-w-0 space-y-grid">
        {errorNotice(snapshot)}
        <DialogPresence>
          {edit && (
            <RecordingDialog
              initial={edit}
              rates={snap?.io}
              close={() => setEdit(undefined)}
              changed={() => {
                policy.refresh();
                setRevision((n) => n + 1);
              }}
            />
          )}
        </DialogPresence>
        <MetricArchive
          key={revision}
          defaults={policy.review}
          rates={snapshot.loadError ? undefined : snap?.io}
          autoRefresh={seconds > 0}
        />
        {snap ? (
          <>
            <Card>
              <CardHeader className="flex-wrap">
                <CardTitle>{t('mon.cpuCores', { count: snap.cpu.cores })}</CardTitle>
                <span className="text-xs text-muted-foreground break-words">
                  {snap.cpu.model_name}
                </span>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                  {snap.cpu.per_core.map((val, idx) => (
                    <div key={idx} className="rounded-md border border-border/75 bg-muted/45 p-2.5">
                      <div className="flex items-center justify-between text-xs tabular-nums">
                        <span className="text-muted-foreground">C{idx}</span>
                        <span className="font-semibold">{formatPercent(val)}</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border">
                        <div
                          className={
                            val >= 85
                              ? 'h-full rounded-full bg-destructive transition-all'
                              : val >= 65
                                ? 'h-full rounded-full bg-warning transition-all'
                                : 'h-full rounded-full bg-primary transition-all'
                          }
                          style={{ width: `${Math.min(100, val)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <div className="grid grid-cols-1 gap-grid lg:grid-cols-2">
              {rankings.map(({ source, title, columns }) => (
                <Card key={source}>
                  <CardHeader>
                    <CardTitle>{t(title)}</CardTitle>
                  </CardHeader>
                  <CardContent className="p-0">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('mon.pid')}</TableHead>
                          <TableHead>{t('common.name')}</TableHead>
                          {columns.map((metric) => (
                            <TableHead key={metric}>{t(`mon.${metric}`)}</TableHead>
                          ))}
                          {isAdmin && (
                            <TableHead className="w-12 text-right">{t('common.actions')}</TableHead>
                          )}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {snap[source].map((p) => (
                          <TableRow key={p.pid}>
                            <TableCell className="tabular-nums">{p.pid}</TableCell>
                            <TableCell
                              title={p.name}
                              className="max-w-[200px] truncate font-medium"
                            >
                              {p.name}
                            </TableCell>
                            {columns.map((metric) => (
                              <TableCell key={metric} className="tabular-nums">
                                {metric === 'cpu' ? formatPercent(p.cpu) : formatBytes(p.rss)}
                              </TableCell>
                            ))}
                            {isAdmin && (
                              <TableCell className="text-right">
                                <AsyncButton
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={!!snapshot.loadError || !p.can_terminate}
                                  aria-label={t('mon.killProcess')}
                                  title={t('mon.killProcess')}
                                  confirm={{
                                    title: t('mon.killTitle', { name: p.name, pid: p.pid }),
                                    description: t('mon.killDesc'),
                                    confirmText: t('mon.killProcess'),
                                    destructive: true,
                                  }}
                                  onClick={() => killProcess(p.pid, p.started)}
                                >
                                  <XCircle className="size-4 text-destructive" />
                                </AsyncButton>
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                        {!snap[source].length && (
                          <TableRow>
                            <TableCell
                              colSpan={isAdmin ? 5 : 4}
                              className="py-6 text-center text-muted-foreground"
                            >
                              {t('common.empty')}
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        ) : (
          snapshot.loading && (
            <div
              role="status"
              className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
            >
              <Spinner className="size-4 text-primary/80" />
              <span>{t('common.loading')}</span>
            </div>
          )
        )}
      </TabsContent>
      <TabsContent value="alerts" className="min-w-0 space-y-grid">
        {errorNotice(snapshot)}
        <AlertCenter
          devices={Object.keys(snap?.io.disk ?? {})}
          disks={snap?.disks.map((d) => d.path) ?? []}
          interfaces={snap?.networks.map((n) => n.name) ?? []}
        />
      </TabsContent>
    </Tabs>
  );
}
