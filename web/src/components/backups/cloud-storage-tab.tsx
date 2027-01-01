import { useCallback, useState } from 'react';
import { ArrowsClockwise, PencilSimple, PlugsConnected, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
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
import { getCachedResponse } from '@/lib/query-cache';
import { api } from '@/lib/api';
import {
  linkedTarget,
  storageKinds,
  targetAddress,
  type StorageTarget,
} from '@/lib/backups/storage';
import { StorageTargetDialog } from './storage-target-dialog';

export function CloudStorageTab() {
  const { t } = useI18n();
  const [targets, setTargets] = useState(() =>
    getCachedResponse<StorageTarget[]>('/backup-targets'),
  );
  const [editing, setEditing] = useState<StorageTarget | 'new'>();
  const load = useCallback(async (read: PollFetcher) => {
    setTargets(await read<StorageTarget[]>('/backup-targets'));
  }, []);
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });

  async function testTarget(target: StorageTarget) {
    const result = await api.post<{ reachable: boolean; error?: string }>(
      `/backup-targets/${target.id}/test`,
      { revision: target.revision },
      true,
    );
    if (result.reachable) toast.success(target.name + ' · ' + t('bk.testOk'));
    else toast.error(target.name + ' · ' + (result.error || t('common.failed')));
  }

  return (
    <CardContent className="space-y-4 p-4">
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          disabled={loading}
          onClick={refresh}
          aria-label={t('common.refresh')}
          title={t('common.refresh')}
        >
          <ArrowsClockwise />
        </Button>
        <Button size="sm" disabled={loading || !!loadError} onClick={() => setEditing('new')}>
          <Plus weight="bold" /> {t('bk.addStorage')}
        </Button>
      </div>
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      {(!loadError || !!targets?.length) && (
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('bk.storageType')}</TableHead>
                <TableHead>{t('bk.endpoint')}</TableHead>
                <TableHead>{t('bk.prefix')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!targets?.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {!targets ? t('common.loading') : t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                targets.map((target) => {
                  const linked = linkedTarget(target);
                  const address = targetAddress(target);
                  const folder = target.bucket
                    ? [target.bucket, target.prefix].filter(Boolean).join('/')
                    : target.prefix || '/';
                  const usage = t('bk.storageUsage', {
                    schedules: target.schedules,
                    copies: target.copies,
                  });
                  return (
                    <TableRow key={target.id}>
                      <TableCell>
                        <div className="max-w-60 truncate font-medium" title={target.name}>
                          {target.name}
                        </div>
                        {linked && (
                          <div className="mt-0.5 text-xs text-muted-foreground">{usage}</div>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{storageKinds[target.kind]}</Badge>
                      </TableCell>
                      <TableCell className="max-w-64 truncate font-mono text-xs" title={address}>
                        {address}
                      </TableCell>
                      <TableCell className="max-w-56 truncate font-mono text-xs" title={folder}>
                        {folder}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <AsyncButton
                            size="sm"
                            variant="outline"
                            onClick={() => testTarget(target)}
                          >
                            <PlugsConnected className="size-3.5" />
                            {t('bk.testTarget')}
                          </AsyncButton>
                          <Button size="sm" variant="ghost" onClick={() => setEditing(target)}>
                            <PencilSimple /> {t('common.edit')}
                          </Button>
                          <AsyncButton
                            size="icon-sm"
                            variant="ghost"
                            disabled={linked}
                            aria-label={t('common.delete') + ' ' + target.name}
                            title={linked ? usage : t('common.delete')}
                            confirm={{
                              title: t('bk.deleteStorage', { name: target.name }),
                              description: address + ' · ' + folder,
                              destructive: true,
                              confirmText: t('common.delete'),
                            }}
                            onClick={async () => {
                              await api.delete(
                                `/backup-targets/${target.id}?revision=${target.revision}`,
                                true,
                              );
                              refresh();
                            }}
                          >
                            <Trash className="text-destructive" />
                          </AsyncButton>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}
      <DialogPresence>
        {editing && (
          <StorageTargetDialog
            target={editing === 'new' ? null : editing}
            close={() => setEditing(undefined)}
            saved={() => {
              setEditing(undefined);
              refresh();
            }}
          />
        )}
      </DialogPresence>
    </CardContent>
  );
}
