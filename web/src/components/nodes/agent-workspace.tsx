import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { agentPath } from '@/lib/agent-target';
import { useI18n } from '@/hooks/use-i18n';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { AgentFirewall, type ManagedRules } from './agent-firewall';
import { TerminalWorkspace } from '@/components/terminal/terminal-workspace';
import { DockerWorkspace } from '@/components/containers/docker-workspace';
import { useReport, type AgentViewProps } from './use-agent-report';
import { ReportStatus } from './report-status';
import { Directory } from './agent-directory';
import { Services, Journal } from './agent-system';
import { Overview } from './agent-overview';
import { RemoteInventory } from './remote-inventory';
import { MetricArchive } from '@/components/monitor/metric-archive';
import { useRefreshSeconds } from '@/hooks/use-refresh-preferences';

function Firewall({ node, lock }: AgentViewProps) {
  const { t } = useI18n();
  const report = useReport<{
    managed?: ManagedRules;
    ledger_error?: string;
    reports: { tool: string; ok: boolean; output: string }[];
  }>(node, 'firewall.status', {});
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {t('agx.rules')}
        </CardTitle>
        <ReportStatus report={report} />
      </CardHeader>
      <CardContent className="space-y-2">
        {report.data?.ledger_error && (
          <p role="alert" className="text-sm text-destructive">
            {report.data.ledger_error}
          </p>
        )}
        {report.data?.managed && (
          <AgentFirewall
            node={node}
            data={report.data.managed}
            lock={lock}
            reload={report.reload}
          />
        )}
        {report.data?.reports.map((item) => (
          <details key={item.tool} className="rounded-md border px-3 py-2">
            <summary className="cursor-pointer text-sm">
              {item.tool}{' '}
              <Badge variant={item.ok ? 'success' : 'secondary'}>
                {t(item.ok ? 'common.success' : 'common.failed')}
              </Badge>
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto font-mono text-xs break-all whitespace-pre-wrap">
              {item.output || t('common.empty')}
            </pre>
          </details>
        ))}
      </CardContent>
    </Card>
  );
}

function RemoteTerminal({ node }: AgentViewProps) {
  const { t } = useI18n();
  const report = useReport<{ terminal?: boolean }>(node, 'ping', {});
  const [open, setOpen] = useState(false);
  if (open) return <TerminalWorkspace node={node} />;
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {t('nav.terminal')}
        </CardTitle>
        <ReportStatus report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        {report.data && (
          <p className="text-sm text-muted-foreground">
            {t(report.data.terminal ? 'agx.terminalScope' : 'agx.terminalDisabled')}
          </p>
        )}
        {report.data?.terminal && (
          <Button onClick={() => setOpen(true)}>{t('agx.connectTerminal')}</Button>
        )}
      </CardContent>
    </Card>
  );
}

function RemoteMonitor({ node }: Pick<AgentViewProps, 'node'>) {
  const [seconds, setSeconds] = useRefreshSeconds('monitor', 5);
  return (
    <div className="space-y-grid">
      <Overview node={node} seconds={seconds} onSecondsChange={setSeconds} />
      <MetricArchive node={node} autoRefresh={seconds > 0} />
    </div>
  );
}

export default function AgentWorkspace({ node, lock }: AgentViewProps) {
  const { t } = useI18n();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  switch (pathname.replace(/\/$/, '')) {
    case '':
      return <Overview node={node} />;
    case '/monitor':
      return <RemoteMonitor node={node} />;
    case '/terminal':
      return <RemoteTerminal node={node} lock={lock} />;
    case '/containers':
      return <DockerWorkspace key={node.id + ':' + node.binding} node={node} lock={lock} />;
    case '/files':
      return <Directory node={node} lock={lock} />;
    case '/system':
      return <Services node={node} lock={lock} />;
    case '/firewall':
      return <Firewall node={node} lock={lock} />;
    case '/logs':
      return <Journal node={node} key={search} />;
    case '/websites':
      return <RemoteInventory node={node} kind="websites" />;
    case '/apps':
      return <RemoteInventory node={node} kind="apps" />;
    case '/databases':
      return <RemoteInventory node={node} kind="databases" />;
    case '/backups':
      return <RemoteInventory node={node} kind="backups" />;
    case '/schedules':
      return <RemoteInventory node={node} kind="schedules" />;
    case '/tasks':
      return <RemoteInventory node={node} kind="tasks" />;
    default:
      return (
        <Card>
          <CardHeader>
            <CardTitle>{node.name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm">{t('agx.localOnly')}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => navigate(agentPath('/', node))}>
                {t('nav.dashboard')}
              </Button>
              <Button onClick={() => navigate(pathname)}>{t('agx.returnLocal')}</Button>
            </div>
          </CardContent>
        </Card>
      );
  }
}
