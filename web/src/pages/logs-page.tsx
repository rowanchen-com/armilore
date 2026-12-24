import { useEffect, useState } from 'react';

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
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface LogRow {
  id: number;
  resource: string;
  action: string;
  target: string;
  actor: string;
  client_ip: string;
  status: string;
  created_at: number;
}

export function LogsPage() {
  const { t } = useI18n();
  const [logs, setLogs] = useState<LogRow[]>([]);

  useEffect(() => {
    api
      .get<LogRow[]>('/logs/operations')
      .then((r) => setLogs(r || []))
      .catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('nav.logs')}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('logs.time')}</TableHead>
              <TableHead>{t('logs.actor')}</TableHead>
              <TableHead>{t('logs.resource')}</TableHead>
              <TableHead>{t('logs.action')}</TableHead>
              <TableHead>{t('logs.target')}</TableHead>
              <TableHead>{t('logs.clientIp')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {logs.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              logs.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="font-mono tabular-nums">
                    {formatTimestamp(l.created_at)}
                  </TableCell>
                  <TableCell className="font-medium">{l.actor}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{l.resource}</Badge>
                  </TableCell>
                  <TableCell className="font-mono tabular-nums">{l.action}</TableCell>
                  <TableCell className="font-mono tabular-nums">{l.target || '—'}</TableCell>
                  <TableCell className="font-mono tabular-nums">{l.client_ip}</TableCell>
                  <TableCell>
                    <Badge variant={l.status === 'failed' ? 'destructive' : 'success'}>
                      {l.status}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
