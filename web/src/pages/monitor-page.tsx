import { useCallback, useEffect, useRef, useState } from 'react';
import { BellRinging as BellRing, XCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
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
import { formatBytes, formatPercent, formatTimestamp } from '@/lib/format';

interface AlertRule {
  metric: string;
  threshold: number;
  enabled: boolean;
}

interface AlertEvent {
  id: number;
  metric: string;
  value: number;
  threshold: number;
  raised_at: number;
  resolved_at: number | null;
}

interface SystemSnap {
  cpu: { model_name: string; cores: number; per_core: number[] };
  top_cpu: { pid: number; name: string; cpu: number; rss: number }[];
  top_memory: { pid: number; name: string; cpu: number; rss: number }[];
}

export function MonitorPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [rules, setRules] = useState<AlertRule[]>([]);
  const confirmed = useRef(new Map<string, AlertRule>());
  const writes = useRef(new Map<string, Promise<void>>());
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [snap, setSnap] = useState<SystemSnap | null>(null);

  const load = useCallback(
    (silent = false) =>
      Promise.all([
        silent ? null : api.get<AlertRule[]>('/monitor/thresholds'),
        api.get<AlertEvent[]>('/monitor/alerts', silent),
        api.get<SystemSnap>('/system/info', silent),
      ])
        .then(([r, a, s]) => {
          if (r) {
            confirmed.current = new Map(r.map((rule) => [rule.metric, rule]));
            setRules(r);
          }
          setAlerts(a || []);
          setSnap(s);
        })
        .catch((err: unknown) => {
          if (!silent) toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [load]);

  function metricName(metric: string) {
    if (metric === 'cpu') return t('mon.cpu');
    if (metric === 'memory') return t('dash.memory');
    if (metric === 'disk') return t('mon.disk');
    return metric;
  }

  function changeRule(next: AlertRule) {
    const key = next.metric;
    const show = (rule: AlertRule) =>
      setRules((prev) => prev.map((item) => (item.metric === key ? rule : item)));
    show(next);
    const request = (writes.current.get(key) ?? Promise.resolve()).then(async () => {
      try {
        await api.put('/monitor/thresholds', { rules: [next] });
        confirmed.current.set(key, next);
      } catch (err) {
        const previous = confirmed.current.get(key);
        if (writes.current.get(key) === request && previous) show(previous);
        toast.error(errorMessage(err));
      } finally {
        if (writes.current.get(key) === request) writes.current.delete(key);
      }
    });
    writes.current.set(key, request);
  }

  async function killProcess(pid: number) {
    if (!isAdmin) return;
    try {
      await api.post('/system/processes/kill', { pid });
      toast.success(t('mon.killed', { pid }));
      await load(true);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle>{t('mon.cpuCores', { count: snap?.cpu.cores ?? 0 })}</CardTitle>
          <span className="text-xs text-muted-foreground break-words">{snap?.cpu.model_name}</span>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {(snap?.cpu.per_core || []).map((val, idx) => (
              <div key={idx} className="rounded-md border bg-muted p-2.5">
                <div className="flex items-center justify-between font-mono text-xs tabular-nums">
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
                    <TableCell className="font-mono tabular-nums">{p.pid}</TableCell>
                    <TableCell title={p.name} className="font-medium break-all">
                      {p.name}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{formatPercent(p.cpu)}</TableCell>
                    <TableCell className="font-mono tabular-nums">{formatBytes(p.rss)}</TableCell>
                    {isAdmin && (
                      <TableCell className="text-right">
                        <AsyncButton
                          variant="ghost"
                          size="icon-sm"
                          disabled={p.pid <= 1}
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
                    <TableCell className="font-mono tabular-nums">{p.pid}</TableCell>
                    <TableCell title={p.name} className="font-medium break-all">
                      {p.name}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">{formatBytes(p.rss)}</TableCell>
                    <TableCell className="font-mono tabular-nums">{formatPercent(p.cpu)}</TableCell>
                    {isAdmin && (
                      <TableCell className="text-right">
                        <AsyncButton
                          variant="ghost"
                          size="icon-sm"
                          disabled={p.pid <= 1}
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

      <div className="grid grid-cols-1 gap-grid lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle>
              <BellRing className="size-4 text-primary" />
              {t('mon.thresholdRules')}
            </CardTitle>
            {!isAdmin && <span className="text-xs text-muted-foreground">{t('mon.readOnly')}</span>}
          </CardHeader>
          <CardContent className="space-y-3">
            {rules.map((r) => (
              <div
                key={r.metric}
                className="flex items-center justify-between gap-3 rounded-md border bg-muted p-3"
              >
                <div className="flex items-center gap-3">
                  <Switch
                    checked={r.enabled}
                    disabled={!isAdmin}
                    title={!isAdmin ? t('auth.adminRequired') : undefined}
                    aria-label={metricName(r.metric)}
                    onCheckedChange={(enabled) => changeRule({ ...r, enabled })}
                  />
                  <span className="text-sm font-medium">{metricName(r.metric)}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    min={10}
                    max={99}
                    step="any"
                    key={r.threshold}
                    defaultValue={r.threshold}
                    readOnly={!isAdmin}
                    aria-label={metricName(r.metric) + ' %'}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') e.currentTarget.value = String(r.threshold);
                      if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                    }}
                    onBlur={(e) => {
                      const input = e.currentTarget;
                      if (!input.value || !input.validity.valid) {
                        input.value = String(r.threshold);
                        toast.error(t('mon.range'));
                        return;
                      }
                      if (input.valueAsNumber !== r.threshold)
                        changeRule({ ...r, threshold: input.valueAsNumber });
                    }}
                    className="w-[82px] text-right font-mono tabular-nums"
                  />
                  <span className="text-xs text-muted-foreground">%</span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle>{t('mon.alertEvents')}</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('mon.metric')}</TableHead>
                  <TableHead>{t('mon.value')}</TableHead>
                  <TableHead>{t('mon.threshold')}</TableHead>
                  <TableHead>{t('mon.raisedAt')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {alerts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  alerts.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell>{metricName(a.metric)}</TableCell>
                      <TableCell className="font-mono tabular-nums">
                        {formatPercent(a.value)}
                      </TableCell>
                      <TableCell className="font-mono tabular-nums">{a.threshold}%</TableCell>
                      <TableCell className="font-mono tabular-nums">
                        {formatTimestamp(a.raised_at)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={a.resolved_at ? 'success' : 'destructive'}>
                          {a.resolved_at ? t('mon.resolved') : t('mon.firing')}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
