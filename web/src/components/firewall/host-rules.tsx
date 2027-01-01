import { TerminalWindow } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import type { FirewallData } from './use-firewall';
import { useRuleList } from './use-rule-list';

export function HostRules({ data }: { data: FirewallData }) {
  const { t } = useI18n();
  const { rules: hostRules, reports } = data;
  const list = useRuleList('firewall.host', hostRules, (r) =>
    [r.port, r.source, r.action, r.comment].join(' '),
  );
  if (!hostRules.length && !reports.length) return null;
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle className="flex items-center gap-2 text-sm">
          <TerminalWindow className="size-4 text-muted-foreground" />
          {t('fw.hostRules')}
        </CardTitle>
        {list.search}
      </CardHeader>
      <CardContent className="space-y-4">
        {hostRules.length > 0 && (
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('fw.portProtocol')}</TableHead>
                  <TableHead>{t('fw.policy')}</TableHead>
                  <TableHead>{t('fw.source')}</TableHead>
                  <TableHead>{t('fw.comment')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                      {t('fw.noMatch')}
                    </TableCell>
                  </TableRow>
                )}
                {list.rows.map((r, idx) => (
                  <TableRow key={idx}>
                    <TableCell className="font-medium tabular-nums">{r.port}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          r.action === 'ACCEPT'
                            ? 'success'
                            : r.action === 'DROP' || r.action === 'REJECT'
                              ? 'destructive'
                              : 'secondary'
                        }
                        dot
                      >
                        {r.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">{r.source}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.comment}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {list.pager}
          </div>
        )}

        {reports.length > 0 && (
          <div className="space-y-2">
            {reports.map((report) => (
              <details
                key={report.tool}
                className="rounded-md border border-border bg-muted/25 p-3"
              >
                <summary className="cursor-pointer font-mono text-xs font-medium">
                  {report.tool} {report.error ? `· ${t('common.failed')}` : ''}
                </summary>
                <pre className="mt-3 max-h-72 overflow-auto font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
                  {report.text || '—'}
                  {report.truncated ? ' …' : ''}
                </pre>
              </details>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
