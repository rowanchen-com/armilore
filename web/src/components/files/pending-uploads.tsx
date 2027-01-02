import { useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { finished } from './upload-queue';
import { useUploadQueue } from './use-file-upload';
import type { PendingUpload } from '@/lib/files/upload-chunks';

export function PendingUploads({
  items: pending,
  dir,
  busy,
  resume,
  refresh,
}: {
  items: PendingUpload[];
  dir: string;
  busy: boolean;
  resume: (ticket: PendingUpload, file: File) => void;
  refresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const queue = useUploadQueue();
  const { rows } = useSyncExternalStore(queue.subscribe, queue.read);
  const active = new Set(
    rows.filter((row) => row.directory === dir && !finished(row)).map((row) => row.sessionId),
  );
  const items = pending.filter((item) => !active.has(item.id));
  const confirm = useConfirm();
  const picker = useRef<HTMLInputElement>(null);
  const selected = useRef<PendingUpload | null>(null);
  const [removing, setRemoving] = useState(false);
  async function discard(ticket: PendingUpload) {
    if (
      !(await confirm({
        title: t('fs.discardUpload'),
        description: t('fs.discardUploadHint', { name: ticket.name }),
        confirmText: t('fs.discardParts'),
        destructive: true,
      }))
    )
      return;
    setRemoving(true);
    try {
      await api.delete('/files/uploads/' + ticket.id);
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  }
  if (!items.length) return null;
  return (
    <section className="min-w-0 rounded-md border bg-muted/25 px-3 py-2 text-sm">
      <h3 className="font-medium">{t('fs.pendingUploads')}</h3>
      <NativeInput
        type="file"
        hidden
        ref={picker}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          const ticket = selected.current;
          e.currentTarget.value = '';
          selected.current = null;
          if (file && ticket && items.some((item) => item.id === ticket.id)) resume(ticket, file);
        }}
      />
      <ul className="max-h-44 divide-y overflow-y-auto">
        {items
          .toSorted((a, b) => b.expires_at - a.expires_at)
          .map((item) => (
            <li className="flex flex-wrap items-center gap-2 py-2" key={item.id}>
              <div className="min-w-0 flex-1 basis-48">
                <div className="truncate" title={item.name}>
                  {item.name}
                </div>
                {item.source && (
                  <div className="truncate text-xs text-muted-foreground" title={item.source}>
                    {t('fs.uploadOriginal', { name: item.source })}
                  </div>
                )}
                <div className="text-xs tabular-nums text-muted-foreground">
                  {formatBytes(item.received ?? item.offset)} / {formatBytes(item.size)} ·{' '}
                  {t('fs.uploadExpires', { time: formatTimestamp(item.expires_at) })}
                </div>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || removing}
                onClick={() => {
                  selected.current = item;
                  picker.current?.click();
                }}
              >
                {t('fs.selectResume')}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy || removing}
                onClick={() => discard(item)}
              >
                {t('fs.discardParts')}
              </Button>
            </li>
          ))}
      </ul>
    </section>
  );
}
