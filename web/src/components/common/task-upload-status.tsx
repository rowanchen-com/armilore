import type { useTaskUpload } from '@/hooks/use-task-upload';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatSpeed, formatTimestamp, formatRemaining } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';

export function TaskUploadStatus({
  transfer,
  busy,
  discard,
  review,
}: {
  transfer: ReturnType<typeof useTaskUpload>;
  busy: boolean;
  discard: () => Promise<void>;
  review: { bytes: number; chunk_size?: number };
}) {
  const { pending, phase, paused, sent, speed, uncertain } = transfer;
  const { t } = useI18n();
  const eta = phase === 'sending' && speed > 0 ? Math.ceil((review.bytes - sent) / speed) : 0;
  const label =
    phase === 'verifying'
      ? t('fs.uploadVerifying')
      : phase === 'retrying'
        ? t('fs.uploadRetrying')
        : phase === 'finishing'
          ? t('fs.queuing')
          : t('fs.uploading');
  return (
    <>
      {pending && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs tabular-nums">
          <div className="space-y-1">
            <p className="font-medium">
              {t('fs.uploadConfirmed')} {formatBytes(pending.received ?? pending.offset)} /{' '}
              {formatBytes(pending.size)}
            </p>
            {!uncertain && phase !== 'finishing' && (
              <p className="text-muted-foreground">
                {t('fs.uploadExpires', { time: formatTimestamp(pending.expires_at) })}
              </p>
            )}
          </div>
          {!busy && !uncertain && (
            <Button type="button" size="xs" variant="outline" onClick={() => void discard()}>
              {t('fs.discardParts')}
            </Button>
          )}
        </div>
      )}
      {paused && <p role="status">{t('fs.uploadPaused')}</p>}
      {review.chunk_size && !phase && !uncertain && !paused && (
        <p className="text-xs text-muted-foreground">
          {t('fs.resumeHint', { size: formatBytes(review.chunk_size) })}
        </p>
      )}
      {phase && (
        <div className="space-y-1" role="status">
          <div className="flex flex-wrap justify-between gap-2 tabular-nums">
            <span>{label}</span>
            <span>
              {formatBytes(sent)} / {formatBytes(review.bytes)}
            </span>
          </div>
          <ProgressBar
            aria-label={label}
            className="h-2"
            value={sent}
            max={review.bytes}
          />
          {eta > 0 && (
            <div className="flex flex-wrap justify-between gap-x-2 text-xs tabular-nums text-muted-foreground">
              <span>{formatSpeed(speed)}</span>
              <span>{t('fs.uploadRemaining', { time: formatRemaining(eta) })}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
