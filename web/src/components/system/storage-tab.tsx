import { useCallback, useEffect, useState } from 'react';
import { HardDrives } from '@phosphor-icons/react';

import { useLocation } from 'react-router';
import { toast } from 'sonner';

import { DialogPresence } from '@/components/ui/dialog';
import { RefreshButton } from '@/components/common/refresh-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { apiRequest } from '@/lib/api';
import { Devices } from './storage/devices';
import { MountEditor } from './storage/mount-editor';
import { Mounts } from './storage/mounts';
import { Raid } from './storage/raid';
import { Lvm, type LvmInventory } from './storage/lvm';
import type { Inventory, MountDraft, MountList } from './storage/model';

export function StorageTab() {
  const { t } = useI18n();
  const { hash } = useLocation();
  const [inventory, setInventory] = useState<Inventory>();
  const [mounts, setMounts] = useState<MountList>();
  const [lvm, setLvm] = useState<LvmInventory>();
  const [draft, setDraft] = useState<MountDraft>();
  const [pending, setPending] = useState(false);

  const disks = usePolling(
    useCallback(async (read: PollFetcher) => {
      setInventory(await read<Inventory>('/system/storage'));
    }, []),
    { pollMs: 0, delayMs: 0 },
  );
  const table = usePolling(
    useCallback(async (read: PollFetcher) => {
      setMounts(await read<MountList>('/toolbox/fstab'));
    }, []),
    { pollMs: 0, delayMs: 0 },
  );
  const lvmPoll = usePolling(
    useCallback(async (read: PollFetcher) => {
      setLvm(await read<LvmInventory>('/system/storage/lvm'));
    }, []),
    { pollMs: 0, delayMs: 0 },
  );

  const ready = !!mounts;
  useEffect(() => {
    if (hash === '#fstab' && ready)
      document.getElementById('fstab')?.scrollIntoView({ block: 'nearest' });
  }, [hash, ready]);

  const disabled = pending || table.loading || !!table.loadError || !mounts?.revision;
  function refresh() {
    disks.refresh();
    table.refresh();
    lvmPoll.refresh();
  }

  async function submit(
    method: 'POST' | 'PUT' | 'DELETE',
    fields: MountDraft | Record<string, unknown>,
  ) {
    if (disabled) return;
    setPending(true);
    try {
      await apiRequest('/toolbox/fstab', { method, body: JSON.stringify(fields) });
      toast.success(t('common.changesSaved'));
      setDraft(undefined);
    } finally {
      setPending(false);
      refresh();
    }
  }
  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader className="flex-wrap gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <HardDrives className="size-4 text-primary" />
            {t('sysx.storageTitle')}
          </CardTitle>
          <RefreshButton loading={pending || disks.loading || table.loading} onClick={refresh} />
        </CardHeader>
        <CardContent className="p-0">
          {disks.loadError ? (
            <Alert variant="destructive">
              <AlertDescription>{disks.loadError}</AlertDescription>
            </Alert>
          ) : inventory ? (
            <Devices
              devices={inventory.devices}
              mounts={mounts}
              disabled={disabled || disks.loading}
              onMount={setDraft}
            />
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
          )}
        </CardContent>
      </Card>
      {lvm && <Lvm data={lvm} />}
      {table.loadError && (
        <Alert variant="destructive">
          <AlertDescription>{table.loadError}</AlertDescription>
        </Alert>
      )}
      {mounts && <Mounts mounts={mounts} disabled={disabled} onEdit={setDraft} onSubmit={submit} />}
      {inventory && !disks.loadError && <Raid arrays={inventory.arrays} raw={inventory.raid} />}
      <DialogPresence>
        {draft && (
          <MountEditor
            initial={draft}
            pending={pending}
            onClose={() => setDraft(undefined)}
            onSave={(fields) => submit('POST', fields)}
          />
        )}
      </DialogPresence>
    </div>
  );
}
