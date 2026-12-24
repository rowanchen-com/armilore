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

export function ContainersPage() {
  const { t } = useI18n();
  const [available, setAvailable] = useState(false);
  const [items, setItems] = useState<Record<string, string>[]>([]);

  useEffect(() => {
    api
      .get<{ available: boolean; containers: Record<string, string>[] }>('/containers')
      .then((res) => {
        setAvailable(res.available);
        setItems(res.containers || []);
      })
      .catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('nav.containers')}</CardTitle>
        <Badge variant={available ? 'success' : 'secondary'}>
          {available ? t('containers.dockerReady') : t('containers.dockerUnavailable')}
        </Badge>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('containers.id')}</TableHead>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('containers.image')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('containers.ports')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              items.map((c, idx) => (
                <TableRow key={idx}>
                  <TableCell className="font-mono tabular-nums">{c.ID}</TableCell>
                  <TableCell className="font-medium">{c.Names}</TableCell>
                  <TableCell className="font-mono tabular-nums">{c.Image}</TableCell>
                  <TableCell>
                    <Badge variant={c.State === 'running' ? 'success' : 'secondary'}>
                      {c.Status}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">{c.Ports || '—'}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
