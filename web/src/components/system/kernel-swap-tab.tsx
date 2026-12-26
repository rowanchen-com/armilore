import { useCallback, useEffect, useState } from 'react';
import {
  Gauge,
  HardDrive,
  HardDrives,
  PencilSimple,
  Plus,
  SlidersHorizontal,
  Trash,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';

interface HostToolboxView {
  editable: boolean;
  hostname: string;
  timezone: string;
  swap_total: number;
  swap_used: number;
  sysctl: Record<string, string>;
}

interface FstabEntry {
  device: string;
  mount_point: string;
  fs_type: string;
  options: string;
  dump: string;
  pass: string;
  mounted: boolean;
  protected: boolean;
}

interface FstabListView {
  revision: string;
  editable: boolean;
  entries: FstabEntry[];
}

interface FstabDraft {
  old_device?: string;
  old_mount_point?: string;
  device: string;
  mount_point: string;
  fs_type: string;
  options: string;
  dump: string;
  pass: string;
}

const DEFAULT_SYSCTL_KEYS = [
  'vm.swappiness',
  'net.core.somaxconn',
  'net.ipv4.tcp_max_syn_backlog',
  'net.ipv4.ip_forward',
  'fs.file-max',
];

const FS_TYPES = ['ext4', 'ext3', 'xfs', 'btrfs', 'nfs', 'nfs4', 'cifs', 'swap', 'tmpfs', 'auto'];

export function KernelSwapTab() {
  const { t } = useI18n();
  const [editable, setEditable] = useState(false);
  const [hostname, setHostname] = useState('');
  const [timezone, setTimezone] = useState('');
  const [swapTotal, setSwapTotal] = useState(0);
  const [swapUsed, setSwapUsed] = useState(0);
  const [swapMb, setSwapMb] = useState('2048');
  const [sysctl, setSysctl] = useState<Record<string, string>>({});
  const [revision, setRevision] = useState('');
  const [fstabEntries, setFstabEntries] = useState<FstabEntry[]>([]);
  const [fstabDraft, setFstabDraft] = useState<FstabDraft | null>(null);
  const [unmountOnDelete, setUnmountOnDelete] = useState(true);

  const load = useCallback(async () => {
    try {
      const [res, fstab] = await Promise.all([
        api.get<HostToolboxView>('/toolbox/host'),
        api.get<FstabListView>('/toolbox/fstab'),
      ]);
      setEditable(res.editable);
      setHostname(res.hostname || '');
      setTimezone(res.timezone || '');
      setSwapTotal(res.swap_total || 0);
      setSwapUsed(res.swap_used || 0);
      setSysctl(res.sysctl || {});
      setRevision(fstab.revision);
      setFstabEntries(fstab.entries || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function syncClock() {
    try {
      const { unix, timezone: zone } = await api.post<{ unix: number; timezone: string }>(
        '/toolbox/time/sync',
        {},
      );
      const instant = new Date(unix * 1000);
      let stamp = instant.toISOString();
      try {
        stamp = instant.toLocaleString(undefined, { timeZone: zone, timeZoneName: 'short' });
      } catch {
        /* Unknown host zone, show UTC. */
      }
      toast.success(t('sysx.synced'), { description: stamp });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function saveHost() {
    try {
      await api.put('/toolbox/host', { hostname, timezone, sysctl });
      toast.success(t('common.save'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function applySwap(sizeMb: number) {
    try {
      await api.post('/toolbox/swap', { size_mb: sizeMb });
      toast.success(t('common.save'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function saveFstabEntry() {
    if (!fstabDraft) return;
    try {
      await api.post('/toolbox/fstab', { ...fstabDraft, revision });
      toast.success(t('common.save'));
      setFstabDraft(null);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function deleteFstabEntry(entry: FstabEntry) {
    try {
      await apiRequest('/toolbox/fstab', {
        method: 'DELETE',
        body: JSON.stringify({
          revision,
          device: entry.device,
          mount_point: entry.mount_point,
          unmount: unmountOnDelete,
        }),
      });
      toast.success(t('common.delete'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const keys = Object.keys(sysctl).length > 0 ? Object.keys(sysctl) : DEFAULT_SYSCTL_KEYS;

  return (
    <div className="space-y-grid">
      <div className="grid grid-cols-1 gap-grid lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <HardDrive className="size-4 text-primary" />
              {t('sysx.swapTitle')}
            </CardTitle>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatBytes(swapUsed)} / {formatBytes(swapTotal)}
            </span>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1 space-y-1">
              <Label className="text-xs">{t('sysx.swapSizeMb')}</Label>
              <Input
                className="font-mono"
                type="number"
                min={1}
                max={65536}
                value={swapMb}
                onChange={(e) => setSwapMb(e.target.value)}
              />
            </div>
            <AsyncButton
              size="sm"
              disabled={!editable || !Number.isInteger(+swapMb) || +swapMb < 1 || +swapMb > 65536}
              confirm={{
                title: t('sysx.applySwap') + ' · ' + swapMb + ' MiB',
                description: t('tune.swapHint'),
              }}
              onClick={() => applySwap(Number(swapMb))}
            >
              {t('sysx.applySwap')}
            </AsyncButton>
            <AsyncButton
              size="sm"
              variant="outline"
              disabled={!editable}
              confirm={{
                title: t('sysx.disableSwap'),
                description: t('tune.swapHint'),
                destructive: true,
              }}
              onClick={() => applySwap(0)}
            >
              {t('sysx.disableSwap')}
            </AsyncButton>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <SlidersHorizontal className="size-4 text-primary" />
              {t('sysx.hostMeta')}
            </CardTitle>
            <AsyncButton size="sm" disabled={!editable} onClick={saveHost}>
              {t('common.save')}
            </AsyncButton>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">{t('sysx.hostname')}</Label>
              <Input
                className="font-mono"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Label className="text-xs">{t('sysx.timezone')}</Label>
                <AsyncButton
                  size="sm"
                  variant="outline"
                  disabled={!editable}
                  confirm={{ title: t('sysx.sync'), description: t('sysx.syncConfirm') }}
                  onClick={syncClock}
                >
                  {t('sysx.sync')}
                </AsyncButton>
              </div>
              <Input
                className="font-mono"
                placeholder="Asia/Shanghai"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
              />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Gauge className="size-4 text-primary" />
            {t('sysx.sysctl')}
          </CardTitle>
          <AsyncButton size="sm" disabled={!editable} onClick={saveHost}>
            {t('sysx.applySysctl')}
          </AsyncButton>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {keys.map((k) => (
            <div key={k} className="space-y-1">
              <Label className="font-mono text-2xs text-muted-foreground">{k}</Label>
              <Input
                className="font-mono text-xs"
                value={sysctl[k] ?? ''}
                onChange={(e) => setSysctl((prev) => ({ ...prev, [k]: e.target.value }))}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-wrap gap-2">
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <HardDrives className="size-4 text-primary" />
              {t('sysx.fstabTitle')}
            </CardTitle>
            <p className="text-xs text-muted-foreground">{t('sysx.fstabDesc')}</p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={unmountOnDelete} onCheckedChange={setUnmountOnDelete} />
              {t('sysx.fstabUnmountOnDelete')}
            </label>
            <Button
              size="sm"
              disabled={!editable}
              onClick={() =>
                setFstabDraft({
                  device: '',
                  mount_point: '/mnt/data',
                  fs_type: 'ext4',
                  options: 'defaults,nofail',
                  dump: '0',
                  pass: '2',
                })
              }
            >
              <Plus weight="bold" className="size-3.5" />
              {t('sysx.fstabAdd')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {fstabEntries.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">{t('common.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('sysx.fstabDevice')}</TableHead>
                  <TableHead>{t('sysx.fstabMountPoint')}</TableHead>
                  <TableHead>{t('sysx.fstabFsType')}</TableHead>
                  <TableHead>{t('sysx.fstabOptions')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead className="w-24 text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {fstabEntries.map((entry, idx) => (
                  <TableRow key={`${entry.device}-${entry.mount_point}-${idx}`}>
                    <TableCell className="max-w-56 truncate font-mono text-xs" title={entry.device}>
                      {entry.device}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{entry.mount_point}</TableCell>
                    <TableCell className="font-mono text-xs">{entry.fs_type}</TableCell>
                    <TableCell
                      className="max-w-48 truncate font-mono text-xs text-muted-foreground"
                      title={entry.options}
                    >
                      {entry.options}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <Badge variant={entry.mounted ? 'success' : 'secondary'}>
                          {entry.mounted ? t('sysx.fstabMounted') : t('sysx.fstabUnmounted')}
                        </Badge>
                        {entry.protected && (
                          <Badge variant="outline">{t('sysx.fstabProtected')}</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {!entry.protected && editable && (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t('sysx.fstabEdit')}
                            title={t('sysx.fstabEdit')}
                            onClick={() =>
                              setFstabDraft({
                                old_device: entry.device,
                                old_mount_point: entry.mount_point,
                                device: entry.device,
                                mount_point: entry.mount_point,
                                fs_type: entry.fs_type,
                                options: entry.options,
                                dump: entry.dump,
                                pass: entry.pass,
                              })
                            }
                          >
                            <PencilSimple className="size-3.5" />
                          </Button>
                          <AsyncButton
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t('common.delete')}
                            title={t('common.delete')}
                            confirm={{
                              title: `${t('common.delete')} · ${entry.mount_point}`,
                              description: `${entry.device} -> ${entry.mount_point} (${entry.fs_type})`,
                              destructive: true,
                            }}
                            onClick={() => deleteFstabEntry(entry)}
                          >
                            <Trash className="size-3.5 text-destructive" />
                          </AsyncButton>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!fstabDraft} onOpenChange={(o) => !o && setFstabDraft(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {fstabDraft?.old_mount_point ? t('sysx.fstabEdit') : t('sysx.fstabAdd')}
            </DialogTitle>
          </DialogHeader>
          {fstabDraft && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs">{t('sysx.fstabDevice')}</Label>
                <Input
                  className="font-mono text-xs"
                  placeholder="UUID=… · /dev/vdb1"
                  value={fstabDraft.device}
                  onChange={(e) => setFstabDraft({ ...fstabDraft, device: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('sysx.fstabMountPoint')}</Label>
                <Input
                  className="font-mono text-xs"
                  placeholder="/mnt/data"
                  disabled={fstabDraft.fs_type === 'swap'}
                  value={fstabDraft.fs_type === 'swap' ? 'none' : fstabDraft.mount_point}
                  onChange={(e) => setFstabDraft({ ...fstabDraft, mount_point: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('sysx.fstabFsType')}</Label>
                <NativeSelect
                  value={fstabDraft.fs_type}
                  onChange={(e) =>
                    setFstabDraft({
                      ...fstabDraft,
                      options:
                        e.target.value === 'swap'
                          ? 'sw'
                          : fstabDraft.fs_type === 'swap'
                            ? 'defaults,nofail'
                            : fstabDraft.options,
                      dump: e.target.value === 'swap' ? '0' : fstabDraft.dump,
                      pass: e.target.value.startsWith('ext') ? '2' : '0',
                      fs_type: e.target.value,
                      mount_point:
                        e.target.value === 'swap'
                          ? 'none'
                          : fstabDraft.mount_point === 'none'
                            ? '/mnt/data'
                            : fstabDraft.mount_point,
                    })
                  }
                >
                  {Array.from(new Set([...FS_TYPES, fstabDraft.fs_type])).map((fs) => (
                    <NativeSelectOption key={fs} value={fs}>
                      {fs}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs">{t('sysx.fstabOptions')}</Label>
                <Input
                  className="font-mono text-xs"
                  placeholder="defaults,nofail"
                  value={fstabDraft.options}
                  onChange={(e) => setFstabDraft({ ...fstabDraft, options: e.target.value })}
                />
              </div>
              {fstabDraft.fs_type !== 'swap' &&
                (['dump', 'pass'] as const).map((k) => (
                  <label key={k} className="space-y-1 text-xs">
                    {t(k === 'pass' ? 'tune.fsck' : 'tune.dump')}
                    <NativeSelect
                      value={fstabDraft[k]}
                      onChange={(e) => setFstabDraft({ ...fstabDraft, [k]: e.target.value })}
                    >
                      {(k === 'dump' ? ['0', '1'] : ['0', '1', '2']).map((v) => (
                        <NativeSelectOption key={v} value={v}>
                          {v}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setFstabDraft(null)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              disabled={!fstabDraft?.device.trim() || !fstabDraft?.mount_point.trim()}
              onClick={saveFstabEntry}
            >
              {t('common.save')}
            </AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
