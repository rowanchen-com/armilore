import { useEffect, useState } from 'react';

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
import { formatBytes } from '@/lib/format';

/** The parts of `GET /system/info` this page reads. */
interface SystemSnapshot {
  disks: {
    path: string;
    device: string;
    fs_type: string;
    size: number;
    used: number;
    percent: number;
  }[];
  networks: { name: string; mac: string; received: number; sent: number; addresses: string[] }[];
}

export function SystemPage() {
  const { t } = useI18n();
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);

  useEffect(() => {
    api
      .get<SystemSnapshot>('/system/info')
      .then(setSnap)
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader>
          <CardTitle>{t('system.disks')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('system.mountPoint')}</TableHead>
                <TableHead>{t('system.fsType')}</TableHead>
                <TableHead>{t('system.usedTotal')}</TableHead>
                <TableHead>{t('system.usage')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(snap?.disks || []).map((d) => (
                <TableRow key={d.path}>
                  <TableCell className="font-mono font-medium tabular-nums">{d.path}</TableCell>
                  <TableCell className="font-mono tabular-nums">{d.fs_type || '—'}</TableCell>
                  <TableCell className="font-mono tabular-nums">
                    {formatBytes(d.used)} / {formatBytes(d.size)}
                  </TableCell>
                  <TableCell className="font-mono tabular-nums">{d.percent.toFixed(1)}%</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('system.networks')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('system.ipAddress')}</TableHead>
                <TableHead>{t('system.received')}</TableHead>
                <TableHead>{t('system.sent')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(snap?.networks || []).map((n) => (
                <TableRow key={n.name}>
                  <TableCell className="font-medium">{n.name}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {(n.addresses || []).slice(0, 2).join(', ') || '—'}
                  </TableCell>
                  <TableCell className="font-mono tabular-nums">
                    {formatBytes(n.received)}
                  </TableCell>
                  <TableCell className="font-mono tabular-nums">{formatBytes(n.sent)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
