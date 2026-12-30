import { useCallback, useState } from 'react';
import { XCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { useSearchParams } from 'react-router';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

import { AsyncButton } from '@/components/common/async-button';
import { AlertCenter } from '@/components/monitor/alert-center';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { MetricArchive } from '@/components/monitor/metric-archive';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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

import type { DeviceRates } from '@/lib/monitor/metrics';

interface SystemSnap {
  io: DeviceRates;
  disks: { path: string }[];
  networks: { name: string }[];
  cpu: { model_name: string; cores: number; per_core: number[] };
  top_cpu: { pid: number; name: string; cpu: number; rss: number }[];
  top_memory: { pid: number; name: string; cpu: number; rss: number }[];
}

export function MonitorPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const alerts = params.get('tab') === 'alerts';
  const [snap, setSnap] = useState<SystemSnap | null>(null);
  const loadSnap = useCallback(async (read: PollFetcher) => {
    setSnap(await read<SystemSnap>('/system/info'));
  }, []);
  const snapshot = usePolling(loadSnap, { pollMs: 5000, delayMs: 0 });
  const errorNotice = ({ loadError, refresh }: typeof snapshot) =>
    loadError && (
      <div role="alert" className="text-sm text-destructive">
        {loadError}
        <Button variant="link" size="sm" onClick={refresh}>
          {t('common.refresh')}
        </Button>
      </div>
    );

  async function killProcess(pid: number) {
    if (!isAdmin) return;
    try {
      await api.post('/system/processes/kill', { pid });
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
        if (key === 'alerts') next.set('tab', 'alerts');
        else next.delete('tab');
        setParams(next, { replace: true });
      }}
    >
      <TabsList aria-label={t('nav.monitor')}>
        <TabsTrigger value="metrics">{t('nav.monitor')}</TabsTrigger>
        <TabsTrigger value="alerts">{t('mon.alerts')}</TabsTrigger>
      </TabsList>
      {errorNotice(snapshot)}
      <TabsContent value="metrics" className="min-w-0 space-y-grid">
        <MetricArchive rates={snapshot.loadError ? undefined : snap?.io} />
        <Card>
          <CardHeader className="flex-wrap">
            <CardTitle>{t('mon.cpuCores', { count: snap?.cpu.cores ?? 0 })}</CardTitle>
            <span className="text-xs text-muted-foreground break-words">
              {snap?.cpu.model_name}
            </span>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
              {(snap?.cpu.per_core || []).map((val, idx) => (
                <div key={idx} className="rounded-md border bg-muted p-2.5">
                  <div className="flex items-center justify-between text-xs tabular-nums">
                    <span className="text-muted-foreground">C{idx}</span>
                    <span className="font-semibold">{formatPercent(val)}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.min(100, val)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 gap-grid lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{t('mon.topCpu')}</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('mon.pid')}</TableHead>
                    <TableHead>{t('common.name')}</TableHead>
                    <TableHead>{t('mon.cpu')}</TableHead>
                    <TableHead>{t('mon.rss')}</TableHead>
                    {isAdmin && (
                      <TableHead className="w-12 text-right">{t('common.actions')}</TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(snap?.top_cpu || []).map((p) => (
                    <TableRow key={p.pid}>
                      <TableCell className="tabular-nums">{p.pid}</TableCell>
                      <TableCell title={p.name} className="font-medium break-all">
                        {p.name}
                      </TableCell>
                      <TableCell className="tabular-nums">{formatPercent(p.cpu)}</TableCell>
                      <TableCell className="tabular-nums">{formatBytes(p.rss)}</TableCell>
                      {isAdmin && (
                        <TableCell className="text-right">
                          <AsyncButton
                            variant="ghost"
                            size="icon-sm"
                            disabled={!!snapshot.loadError || p.pid <= 1}
                            aria-label={t('mon.killProcess')}
                            title={t('mon.killProcess')}
                            confirm={{
                              title: t('mon.killTitle', { name: p.name, pid: p.pid }),
                              description: t('mon.killDesc'),
                              confirmText: t('mon.killProcess'),
                              destructive: true,
                            }}
                            onClick={() => killProcess(p.pid)}
                          >
                            <XCircle className="size-4 text-destructive" />
                          </AsyncButton>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('mon.topMemory')}</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('mon.pid')}</TableHead>
                    <TableHead>{t('common.name')}</TableHead>
                    <TableHead>{t('mon.rss')}</TableHead>
                    <TableHead>{t('mon.cpu')}</TableHead>
                    {isAdmin && (
                      <TableHead className="w-12 text-right">{t('common.actions')}</TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(snap?.top_memory || []).map((p) => (
                    <TableRow key={p.pid}>
                      <TableCell className="tabular-nums">{p.pid}</TableCell>
                      <TableCell title={p.name} className="font-medium break-all">
                        {p.name}
                      </TableCell>
                      <TableCell className="tabular-nums">{formatBytes(p.rss)}</TableCell>
                      <TableCell className="tabular-nums">{formatPercent(p.cpu)}</TableCell>
                      {isAdmin && (
                        <TableCell className="text-right">
                          <AsyncButton
                            variant="ghost"
                            size="icon-sm"
                            disabled={!!snapshot.loadError || p.pid <= 1}
                            aria-label={t('mon.killProcess')}
                            title={t('mon.killProcess')}
                            confirm={{
                              title: t('mon.killTitle', { name: p.name, pid: p.pid }),
                              description: t('mon.killDesc'),
                              confirmText: t('mon.killProcess'),
                              destructive: true,
                            }}
                            onClick={() => killProcess(p.pid)}
                          >
                            <XCircle className="size-4 text-destructive" />
                          </AsyncButton>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      </TabsContent>
      <TabsContent value="alerts" className="min-w-0">
        <AlertCenter
          devices={Object.keys(snap?.io.disk ?? {})}
          disks={snap?.disks.map((d) => d.path) ?? []}
          interfaces={snap?.networks.map((n) => n.name) ?? []}
        />
      </TabsContent>
    </Tabs>
  );
}
