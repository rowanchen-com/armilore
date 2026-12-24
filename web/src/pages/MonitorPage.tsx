import { useCallback, useEffect, useState } from 'react';
import { BellRing, Save } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';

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
  const { t } = useTheme();
  const { session } = useAuth();
  const isAdmin = session?.user.role === 'admin';
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [snap, setSnap] = useState<SystemSnap | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, a, s] = await Promise.all([
        api.get<AlertRule[]>('/monitor/thresholds'),
        api.get<AlertEvent[]>('/monitor/alerts'),
        api.get<SystemSnap>('/system/info'),
      ]);
      setRules(r || []);
      setAlerts(a || []);
      setSnap(s);
    } catch (err) {
      toast.error(String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveRules() {
    if (!isAdmin) return;
    try {
      await api.put('/monitor/thresholds', { rules });
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(String(err));
    }
  }

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      {/* Per-Core CPU Utilization */}
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="ar-title-mark" />
            CPU ({snap?.cpu.cores ?? 0} {t('dash.cores')})
          </CardTitle>
          <span className="text-[12px] text-[var(--ar-text-muted)] truncate max-w-[360px]">
            {snap?.cpu.model_name}
          </span>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {(snap?.cpu.per_core || []).map((val, idx) => (
              <div
                key={idx}
                className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-2.5"
              >
                <div className="flex items-center justify-between text-[12px] font-mono-num">
                  <span className="text-[var(--ar-text-muted)]">C{idx}</span>
                  <span className="font-semibold">{val.toFixed(0)}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ar-border)]">
                  <div
                    className="h-full rounded-full bg-[var(--ar-accent)] transition-all"
                    style={{ width: `${Math.min(100, val)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Top Processes */}
      <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              Top CPU
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>PID</th>
                    <th>{t('common.name')}</th>
                    <th>CPU</th>
                    <th>RSS</th>
                  </tr>
                </thead>
                <tbody>
                  {(snap?.top_cpu || []).map((p) => (
                    <tr key={p.pid}>
                      <td className="font-mono-num">{p.pid}</td>
                      <td className="max-w-[200px] truncate font-medium">{p.name}</td>
                      <td className="font-mono-num">{p.cpu.toFixed(1)}%</td>
                      <td className="font-mono-num">{formatBytes(p.rss)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              Top Memory
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>PID</th>
                    <th>{t('common.name')}</th>
                    <th>RSS</th>
                    <th>CPU</th>
                  </tr>
                </thead>
                <tbody>
                  {(snap?.top_memory || []).map((p) => (
                    <tr key={p.pid}>
                      <td className="font-mono-num">{p.pid}</td>
                      <td className="max-w-[200px] truncate font-medium">{p.name}</td>
                      <td className="font-mono-num">{formatBytes(p.rss)}</td>
                      <td className="font-mono-num">{p.cpu.toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Alert Thresholds + Events */}
      <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              <BellRing className="h-4 w-4 text-[var(--ar-accent)]" />
              阈值告警规则
            </CardTitle>
            {isAdmin ? (
              <Button size="sm" onClick={saveRules}>
                <Save className="h-3.5 w-3.5" />
                {t('common.save')}
              </Button>
            ) : (
              <span className="text-[12px] text-[var(--ar-text-muted)]">
                {t('mon.readOnly')}
              </span>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            {rules.map((r, idx) => (
              <div
                key={r.metric}
                className="flex items-center justify-between gap-3 rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-3"
              >
                <div className="flex items-center gap-3">
                  <Switch
                    checked={r.enabled}
                    disabled={!isAdmin}
                    title={!isAdmin ? t('auth.adminRequired') : undefined}
                    onCheckedChange={(v) => {
                      if (!isAdmin) return;
                      setRules((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, enabled: v } : item))
                      );
                    }}
                  />
                  <span className="font-mono-num uppercase text-[var(--ar-fs-sm)] font-medium">
                    {r.metric}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    min={10}
                    max={99}
                    value={r.threshold}
                    readOnly={!isAdmin}
                    aria-readonly={!isAdmin}
                    onChange={(e) => {
                      if (!isAdmin) return;
                      setRules((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, threshold: Number(e.target.value) } : item
                        )
                      );
                    }}
                    className="w-[82px] text-right font-mono-num"
                  />
                  <span className="text-[12px] text-[var(--ar-text-muted)]">%</span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              告警事件记录
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>指标</th>
                    <th>数值</th>
                    <th>阈值</th>
                    <th>触发时间</th>
                    <th>{t('common.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {alerts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-[var(--ar-text-muted)]">
                        {t('common.empty')}
                      </td>
                    </tr>
                  ) : (
                    alerts.map((a) => (
                      <tr key={a.id}>
                        <td className="font-mono-num uppercase">{a.metric}</td>
                        <td className="font-mono-num">{a.value.toFixed(1)}%</td>
                        <td className="font-mono-num">{a.threshold}%</td>
                        <td className="font-mono-num">{formatTimestamp(a.raised_at)}</td>
                        <td>
                          <Badge variant={a.resolved_at ? 'success' : 'danger'}>
                            {a.resolved_at ? '已恢复' : '告警中'}
                          </Badge>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
