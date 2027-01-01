import { lazy, Suspense, useSyncExternalStore } from 'react';
import { ArrowUpRight, CloudArrowUp } from '@phosphor-icons/react';
import { useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatSpeed } from '@/lib/format';
import { cn } from '@/lib/utils';
import { finished, moving, uploadStatusKeys, type UploadRow } from './upload-queue';
import { useUploadQueue } from './use-file-upload';

const UploadWindow = lazy(() => import('./upload-window'));

function needsReview(row: UploadRow) {
  return row.status === 'conflict' || row.status === 'failed';
}

// The header owns the dialog, outside the route's refresh and Suspense boundaries.
export function UploadIndicator() {
  const { t } = useI18n();
  const queue = useUploadQueue();
  const { open, rows } = useSyncExternalStore(queue.subscribe, queue.read);
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const localFiles = pathname === '/files' && !params.has('node') && !params.has('binding');
  const pending = rows.filter((row) => !finished(row));
  const title =
    t('fs.queueTitle') +
    ' · ' +
    (pending.length ? t('fs.notFinished') + ' ' + pending.length : t('fs.queueDone'));
  return (
    <>
      {rows.length > 0 && !localFiles && (
        <Button
          variant="ghost"
          size="icon"
          title={title}
          aria-label={title}
          className="relative"
          onClick={() => queue.show(true)}
        >
          <CloudArrowUp className="size-[18px]" />
          {!!pending.length && (
            <span
              className={cn(
                'absolute top-1 right-1 size-2 rounded-full border border-background',
                pending.some(needsReview)
                  ? 'bg-destructive'
                  : pending.some(moving)
                    ? 'bg-primary'
                    : 'bg-muted-foreground',
              )}
            />
          )}
        </Button>
      )}
      <Dialog open={open && rows.length > 0} onOpenChange={queue.show}>
        <DialogContent
          drawer
          scrollable={false}
          aria-describedby={undefined}
          className="max-w-2xl"
        >
          <DialogTitle className="flex min-h-16 shrink-0 items-center gap-2 border-b border-border/80 px-5 pr-14 text-base font-semibold sm:px-6">
            <CloudArrowUp className="size-5 text-primary" />
            {t('fs.queueTitle')}
            <span className="text-sm font-normal text-muted-foreground">{t('agx.localNode')}</span>
          </DialogTitle>
          <Suspense fallback={<Spinner className="m-5 size-5" />}>
            <UploadWindow rows={rows} />
          </Suspense>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function UploadStatus() {
  const { t } = useI18n();
  const queue = useUploadQueue();
  const { rows } = useSyncExternalStore(queue.subscribe, queue.read);
  if (!rows.length) return null;
  const pending = rows.filter((row) => !finished(row));
  const current = pending.find(moving) ?? pending[0];
  const speed = current?.status === 'sending' ? current.speed : 0;
  const review = pending.filter(needsReview).length;
  return (
    <button
      type="button"
      onClick={() => queue.show(true)}
      className="flex w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-md border bg-muted/25 px-3 py-2 text-left text-sm hover:bg-muted/65"
    >
      <span className="flex shrink-0 items-center gap-2 font-medium">
        <CloudArrowUp className="size-4 text-primary" />
        {t('fs.queueTitle')}
        <span className="tabular-nums">
          {rows.length - pending.length} / {rows.length}
        </span>
      </span>
      {current && (
        <span className="min-w-0 flex-1 basis-40 truncate" title={current.directory}>
          {current.name}
        </span>
      )}
      {current && moving(current) && (
        <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs tabular-nums text-muted-foreground">
          {current.fileCount === undefined && (
            <ProgressBar
              className="w-24"
              aria-label={current.name}
              max={Math.max(1, current.size)}
              value={current.loaded}
            />
          )}
          {current.status === 'sending'
            ? formatBytes(current.loaded) + ' / ' + formatBytes(current.size)
            : t(uploadStatusKeys[current.status])}
          {speed > 0 && <span>{formatSpeed(speed)}</span>}
        </span>
      )}
      {!!review && (
        <span className="text-destructive">
          {t('fs.queueReview')} · {review}
        </span>
      )}
      {current?.status === 'paused' && <span>{t('fs.queuePaused')}</span>}
      <ArrowUpRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
