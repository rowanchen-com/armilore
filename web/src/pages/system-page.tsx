import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, HardDrives, Network } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { DaemonsTab } from '@/components/system/daemons-tab';
import { DistroAdoptTab } from '@/components/system/distro-adopt-tab';
import { KernelSwapTab } from '@/components/system/kernel-swap-tab';
import { SshToolboxTab } from '@/components/system/ssh-toolbox-tab';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';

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

type SysTab = 'overview' | 'distro' | 'ssh' | 'kernel' | 'daemons';

export function SystemPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<SysTab>('overview');
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchInfo = useCallback(
    (quiet = false) =>
      api
        .get<SystemSnapshot>('/system/info', quiet)
        .then(setSnap)
        .catch((err: unknown) => {
          if (!quiet) toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void fetchInfo(true);
  }, [fetchInfo]);

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await fetchInfo(false);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="space-y-grid">
      <Tabs value={tab} onValueChange={(v) => setTab(v as SysTab)}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="overview">{t('sysx.tabOverview')}</TabsTrigger>
          <TabsTrigger value="distro">{t('sysx.tabDistro')}</TabsTrigger>
          <TabsTrigger value="ssh">{t('sysx.tabSsh')}</TabsTrigger>
          <TabsTrigger value="kernel">{t('sysx.tabKernel')}</TabsTrigger>
          <TabsTrigger value="daemons">{t('sysx.tabDaemons')}</TabsTrigger>
        </TabsList>
      </Tabs>

      {tab === 'distro' ? (
        <DistroAdoptTab />
      ) : tab === 'ssh' ? (
        <SshToolboxTab />
      ) : tab === 'kernel' ? (
        <KernelSwapTab />
      ) : tab === 'daemons' ? (
        <DaemonsTab />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <HardDrives className="size-4 text-primary" />
                {t('system.disks')}
              </CardTitle>
              <Button
                variant="outline"
                size="sm"
                disabled={refreshing}
                onClick={() => void handleRefresh()}
              >
                <ArrowsClockwise
                  weight="regular"
                  className={cn('size-3.5', refreshing && 'animate-spin')}
                />
                {t('common.refresh')}
              </Button>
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
                  {(snap?.disks || []).map((d) => {
                    const pct = Math.max(0, Math.min(100, d.percent));
                    return (
                      <TableRow key={d.path}>
                        <TableCell className="font-mono font-medium tabular-nums">
                          {d.path}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                          {d.device || '—'}
                        </TableCell>
                        <TableCell className="font-mono tabular-nums">{d.fs_type || '—'}</TableCell>
                        <TableCell className="font-mono whitespace-nowrap tabular-nums">
                          {formatBytes(d.used)} / {formatBytes(d.size)}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
                              <div
                                className={cn(
                                  'h-full rounded-full transition-all',
                                  pct >= 90
                                    ? 'bg-destructive'
                                    : pct >= 80
                                      ? 'bg-amber-500'
                                      : 'bg-primary',
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-12 text-right font-mono text-xs font-medium tabular-nums">
                              {formatPercent(d.percent)}
                            </span>
                          </div>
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
                  {(snap?.networks || []).map((n) => (
                    <TableRow key={n.name}>
                      <TableCell className="font-medium">{n.name}</TableCell>
                      <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {n.mac || '—'}
                      </TableCell>
                      <TableCell className="font-mono text-xs break-all tabular-nums">
                        {(n.addresses || []).join(', ') || '—'}
                      </TableCell>
                      <TableCell className="font-mono whitespace-nowrap tabular-nums">
                        {formatBytes(n.received)}
                      </TableCell>
                      <TableCell className="font-mono whitespace-nowrap tabular-nums">
                        {formatBytes(n.sent)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
