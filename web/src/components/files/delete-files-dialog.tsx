import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { FileEntry } from './types';

export function DeleteFilesDialog({
  items,
  recycle,
  close,
  submit,
}: {
  items: FileEntry[];
  recycle: boolean;
  close: () => void;
  submit: (permanent: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const [permanent, setPermanent] = useState(!recycle);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle className="break-all">
            {items.length === 1
              ? t('fs.deleteTitle', { name: items[0].name })
              : t('fsx.batchDelete')}
          </DialogTitle>
          <DialogDescription>{t('fsx.batchSelected', { count: items.length })}</DialogDescription>
        </DialogHeader>
        <div className="max-h-36 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs break-all">
          {items.map((row) => (
            <div key={row.path}>{row.path}</div>
          ))}
        </div>
        <fieldset disabled={busy} className="space-y-2 text-sm">
          {[false, true].map((value) => (
            <label key={String(value)} className="flex items-center gap-2">
              <NativeInput
                type="radio"
                name="permanent"
                checked={permanent === value}
                onChange={() => setPermanent(value)}
              />
              {t(value ? 'fs.purge' : 'fs.moveToBin')}
            </label>
          ))}
        </fieldset>
        <p
          role="status"
          className={permanent ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
        >
          {t(permanent ? 'fs.noUndo' : 'fs.deleteDesc')}
        </p>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={permanent ? 'destructive' : 'default'}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await submit(permanent);
              } finally {
                close();
              }
            }}
          >
            {t(permanent ? 'fs.purge' : 'fs.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
