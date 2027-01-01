import { type AgentTarget } from '@/lib/agent-target';
import { formatBytes, formatPercent, formatUptime } from '@/lib/format';
import { useI18n } from '@/hooks/use-i18n';
import { AutoRefreshSelect } from '@/components/common/auto-refresh-select';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { useReport } from './use-agent-report';
import { ReportStatus } from './report-status';

interface Telemetry {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  uptime: number;
  cpu_cores: number;
  cpu_usage: number;
  memory_total: number;
  memory_used: number;
  load1: number;
  load5: number;
  load15: number;
  disks: { mount: string; used: number; total: number; percent: number }[];
}

export function Overview({
  node,
  seconds = 5,
  onSecondsChange,
}: {
  node: AgentTarget;
  seconds?: number;
  onSecondsChange?: (seconds: number) => void;
}) {
  const { t } = useI18n();
  const report = useReport<Telemetry>(node, 'telemetry', {}, seconds * 1000);
  const data = report.data;
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {t('dash.hostStatus')} · {node.name}
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          {onSecondsChange && <AutoRefreshSelect value={seconds} onChange={onSecondsChange} />}
          <ReportStatus report={report} />
        </div>
      </CardHeader>
      {data && (
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[
              [
                t('dash.cpu'),
                formatPercent(data.cpu_usage),
                data.cpu_cores + ' ' + t('dash.cores'),
              ],
              [
                t('dash.memory'),
                formatPercent((100 * data.memory_used) / Math.max(1, data.memory_total)),
                formatBytes(data.memory_used) + ' / ' + formatBytes(data.memory_total),
              ],
              [
                t('dash.load'),
                [data.load1, data.load5, data.load15].join(' · '),
                [t('dash.detail.load1'), t('dash.detail.load5'), t('dash.detail.load15')].join(
                  ' / ',
                ),
              ],
            ].map(([title, value, caption]) => (
              <div key={title} className="space-y-1 rounded-lg border px-4 py-3">
                <div className="text-xs text-muted-foreground">{title}</div>
                <div className="text-xl font-semibold tabular-nums">{value}</div>
                <p className="text-xs text-muted-foreground">{caption}</p>
              </div>
            ))}
          </div>
          <dl className="grid grid-cols-2 gap-4 md:grid-cols-5">
            {[
              [t('dash.hostname'), data.hostname],
              [t('dash.os'), data.os],
              [t('dash.kernel'), data.kernel],
              [t('dash.arch'), data.arch],
              [t('dash.uptime'), formatUptime(data.uptime, t)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="mt-1 text-sm break-all">{v}</dd>
              </div>
            ))}
          </dl>
          {data.disks.map((disk, i) => (
            <div key={disk.mount + i} className="space-y-1.5">
              <div className="flex justify-between gap-2 text-xs">
                <span className="font-mono break-all">{disk.mount}</span>
                <span className="shrink-0 tabular-nums">
                  {formatBytes(disk.used)} / {formatBytes(disk.total)} ·{' '}
                  {formatPercent(disk.percent)}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: Math.min(disk.percent, 100) + '%' }}
                />
              </div>
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}
