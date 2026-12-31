import { useCallback, useState } from 'react';
import { HardDrives, Network } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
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
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { formatBytes } from '@/lib/format';
import { getCachedResponse } from '@/lib/query-cache';
import { UsageBar } from './storage/usage-bar';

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

export function OverviewTab() {
  const { t } = useI18n();
  const [snap, setSnap] = useState<SystemSnapshot | undefined>(() =>
    getCachedResponse<SystemSnapshot>('/system/info'),
  );
  const { loading, loadError, refresh } = usePolling(
    useCallback(async (read: PollFetcher) => {
      setSnap(await read<SystemSnapshot>('/system/info'));
    }, []),
    { pollMs: 0, delayMs: 0 },
  );
  const emptyRow = (
    <TableRow>
      <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
        {loadError ? '—' : t(snap ? 'common.empty' : 'common.loading')}
      </TableCell>
    </TableRow>
  );
  return (
    <>
      {loadError && (
        <div role="alert" className="text-sm text-destructive">
          {loadError}
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <HardDrives className="size-4 text-primary" />
            {t('system.disks')}
          </CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link to="?tab=storage">{t('sysx.tabStorage')}</Link>
            </Button>
            <RefreshButton loading={loading} onClick={refresh} />
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('system.mountPoint')}</TableHead>
                <TableHead>{t('system.device')}</TableHead>
                <TableHead>{t('system.fsType')}</TableHead>
                <TableHead>{t('system.usedTotal')}</TableHead>
                <TableHead className="w-[200px]">{t('system.usage')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(!snap || !snap.disks.length) && emptyRow}
              {(snap?.disks || []).map((d) => {
                return (
                  <TableRow key={d.path}>
                    <TableCell className="font-medium tabular-nums">{d.path}</TableCell>
                    <TableCell className="text-xs text-muted-foreground tabular-nums">
                      {d.device || '—'}
                    </TableCell>
                    <TableCell className="tabular-nums">{d.fs_type || '—'}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {formatBytes(d.used)} / {formatBytes(d.size)}
                    </TableCell>
                    <TableCell>
                      <UsageBar percent={d.percent} label={d.path} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Network className="size-4 text-primary" />
            {t('system.networks')}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('system.mac')}</TableHead>
                <TableHead>{t('system.ipAddress')}</TableHead>
                <TableHead>{t('system.received')}</TableHead>
                <TableHead>{t('system.sent')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(!snap || !snap.networks.length) && emptyRow}
              {(snap?.networks || []).map((n) => (
                <TableRow key={n.name}>
                  <TableCell className="font-medium">{n.name}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                    {n.mac || '—'}
                  </TableCell>
                  <TableCell className="font-mono text-xs break-all tabular-nums">
                    {(n.addresses || []).join(', ') || '—'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {formatBytes(n.received)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {formatBytes(n.sent)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}
