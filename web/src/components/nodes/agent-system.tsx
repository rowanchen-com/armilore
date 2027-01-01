import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { type AgentTarget, agentCall, agentPath } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { Button } from '@/components/ui/button';
import { AsyncButton } from '@/components/common/async-button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useReport, type AgentViewProps } from './use-agent-report';
import { ReportStatus } from './report-status';

export function Services({ node, lock }: AgentViewProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [filter, setFilter] = usePanelCacheState('search', 'nodes.system', '');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    lock(busy);
    return () => lock(false);
  }, [busy, lock]);
  const report = useReport<{ services: { unit: string; status: string; description?: string }[] }>(
    node,
    'services.scan',
    {},
  );
  const services = report.data?.services.filter((s) =>
    [s.unit, s.description].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>{node.name} · systemd</CardTitle>
        <ReportStatus report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('agx.filterService')}
        />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {services?.map((service) => (
              <TableRow key={service.unit}>
                <TableCell>
                  <div className="font-mono text-xs">{service.unit}</div>
                  <div className="text-xs text-muted-foreground">{service.description}</div>
                </TableCell>
                <TableCell>
                  <Badge variant={service.status === 'active' ? 'success' : 'secondary'} dot>
                    {service.status}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        navigate(agentPath('/logs?unit=' + encodeURIComponent(service.unit), node))
                      }
                    >
                      {t('web.logs')}
                    </Button>
                    {(['start', 'restart', 'stop'] as const)
                      .filter((action) =>
                        service.status === 'active' ? action !== 'start' : action === 'start',
                      )
                      .map((action) => (
                        <AsyncButton
                          key={action}
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          confirm={{
                            title: node.name + ' · ' + t(`sysx.${action}`),
                            description: service.unit,
                            destructive: action !== 'start',
                          }}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const r = await agentCall<{ ok: boolean; stderr: string }>(
                                node,
                                'service.control',
                                { unit: service.unit, action },
                                false,
                              );
                              if (!r.ok) throw new Error(r.stderr || t('common.failed'));
                              toast.success(node.name + ' · ' + t('common.success'));
                            } catch (e) {
                              toast.error(errorMessage(e));
                            } finally {
                              setBusy(false);
                              report.reload();
                            }
                          }}
                        >
                          {t(`sysx.${action}`)}
                        </AsyncButton>
                      ))}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {services?.length === 0 && (
          <p className="text-center text-sm text-muted-foreground">{t('common.empty')}</p>
        )}
      </CardContent>
    </Card>
  );
}

export function Journal({ node }: { node: AgentTarget }) {
  const { t } = useI18n();
  const initial = new URLSearchParams(useLocation().search).get('unit') || 'armilore';
  const [unit, setUnit] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [live, setLive] = usePanelCacheState('refresh', 'nodes.journal', false);
  const report = useReport<{ lines: string[] }>(
    node,
    'logs.tail',
    { unit, lines: 200 },
    live ? 5000 : 0,
  );
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {unit}
        </CardTitle>
        <ReportStatus report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setUnit(draft.trim());
          }}
        >
          <Input
            aria-label={t('common.serviceUnit')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="font-mono"
            required
          />
          <Button type="submit" disabled={!draft.trim()}>
            {t('agx.open')}
          </Button>
          <Button
            type="button"
            variant={live ? 'default' : 'outline'}
            aria-pressed={live}
            onClick={() => setLive(!live)}
          >
            {t('dash.realtime')}
          </Button>
        </form>
        {report.data && (
          <pre className="max-h-[65vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap">
            {report.data.lines.join('\n') || t('common.empty')}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}
