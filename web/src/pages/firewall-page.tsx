import { useEffect, useState } from 'react';
import { toast } from 'sonner';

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
import { api, errorMessage } from '@/lib/api';

/** Payload of `GET /firewall`. */
interface FirewallData {
  reports: { tool: string; error: boolean; text: string; truncated?: boolean }[];
  backend: string;
  enabled: boolean;
  rules: { port: string; action: string; source: string; comment: string }[];
}

export function FirewallPage() {
  const { t } = useI18n();
  const [data, setData] = useState<FirewallData | null>(null);

  useEffect(() => {
    api
      .get<FirewallData>('/firewall')
      .then(setData)
      .catch((e: unknown) => toast.error(errorMessage(e)));
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('nav.firewall')}</CardTitle>
        <Badge variant={data?.enabled ? 'success' : 'secondary'}>
          {!data
            ? t('common.loading')
            : data.backend === 'unavailable'
              ? t('fw.unsupported')
              : data.backend || t('fw.inactive')}
        </Badge>
      </CardHeader>
      <CardContent className="p-0">
        <div className="mb-4 space-y-2 px-5">
          <p className="text-xs text-muted-foreground">{t('fw.hint')}</p>
          {data?.reports?.map((report) => (
            <details key={report.tool} className="rounded-md border p-3">
              <summary className="cursor-pointer font-medium">
                {report.tool} {report.error ? t('common.failed') : ''}
              </summary>
              <pre className="mt-3 max-h-72 overflow-auto text-xs break-all whitespace-pre-wrap">
                {report.text || '—'}
                {report.truncated ? ' …' : ''}
              </pre>
            </details>
          ))}
        </div>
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
            {(data?.rules || []).map((r, idx) => (
              <TableRow key={idx}>
                <TableCell className="font-mono font-medium tabular-nums">{r.port}</TableCell>
                <TableCell>
                  <Badge
                    variant={
                      r.action === 'ACCEPT'
                        ? 'success'
                        : r.action === 'DROP' || r.action === 'REJECT'
                          ? 'destructive'
                          : 'secondary'
                    }
                  >
                    {r.action}
                  </Badge>
                </TableCell>
                <TableCell className="font-mono tabular-nums">{r.source}</TableCell>
                <TableCell>{r.comment}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
