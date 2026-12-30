import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { DEFAULT_CONCURRENCY } from '@/lib/files/upload-chunks';
import { useUploadQueue } from './use-file-upload';

export function UploadSettingsDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const queue = useUploadQueue();
  const [files, setFiles] = useState(String(queue.concurrency.files));
  const [chunks, setChunks] = useState(String(queue.concurrency.chunks));
  const valid = [files, chunks].every(
    (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fs.uploadConcurrency')}</DialogTitle>
          <DialogDescription>{t('fs.uploadConcurrencyHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            queue.setConcurrency(Number(files), Number(chunks));
            close();
          }}
        >
          <div className="grid gap-3 text-sm">
            <label className="flex items-center justify-between gap-4">
              {t('fs.uploadConcurrentFiles')}
              <Input
                type="number"
                min={1}
                step={1}
                required
                className="h-9 w-24 shrink-0 tabular-nums"
                value={files}
                onChange={(e) => setFiles(e.target.value)}
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              {t('fs.uploadConcurrentChunks')}
              <Input
                type="number"
                min={1}
                step={1}
                required
                className="h-9 w-24 shrink-0 tabular-nums"
                value={chunks}
                onChange={(e) => setChunks(e.target.value)}
              />
            </label>
          </div>
          <DialogFooter className="flex-wrap">
            <Button
              type="button"
              variant="ghost"
              className="sm:mr-auto"
              onClick={() => {
                setFiles(String(DEFAULT_CONCURRENCY.files));
                setChunks(String(DEFAULT_CONCURRENCY.chunks));
              }}
            >
              {t('fs.uploadDefaults')}
            </Button>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
