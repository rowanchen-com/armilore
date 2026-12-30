import { memo, useState } from 'react';
import {
  CaretLeft,
  CaretRight,
  CheckCircle,
  WarningCircle,
  SlidersHorizontal,
} from '@phosphor-icons/react';
import { Link } from 'react-router';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { UploadSettingsDialog } from './upload-settings-dialog';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatSpeed, formatTimestamp, formatRemaining } from '@/lib/format';
import { cn } from '@/lib/utils';
import { finished, moving, pausable, uploadStatusKeys, type UploadRow } from './upload-queue';
import { useUploadQueue } from './use-file-upload';

const PAGE_SIZE = 30;

function Actions({ row }: { row: UploadRow }) {
  const { t } = useI18n();
  const queue = useUploadQueue();
  const { id, status } = row;
  const revision = row.existing?.is_dir ? undefined : row.existing?.revision;
  if (status === 'done')
    return (
      <Button variant="link" size="xs" asChild>
        <Link
          to={
            '/files?' +
            new URLSearchParams({
              path:
                row.fileCount === undefined
                  ? row.directory.replace(/[\\/]$/, '') + '/' + row.name
                  : row.directory,
            })
          }
          onClick={() => queue.show(false)}
        >
          {t('fs.fetchOpen')}
        </Link>
      </Button>
    );
  if (status === 'conflict')
    return (
      <>
        {row.alternative && (
          <Button
            size="xs"
            variant="outline"
            title={row.alternative}
            onClick={() => queue.decide('rename', id)}
          >
            {t('fs.keepBoth')}
          </Button>
        )}
        {revision && (
          <AsyncButton
            size="xs"
            variant="outline"
            confirm={{
              title: t('fs.replaceTitle', { name: row.name }),
              description: row.directory,
              confirmText: t('fs.replace'),
              destructive: true,
            }}
            onClick={async () => queue.decide('replace', new Map([[id, revision]]))}
          >
            {t('fs.replace')}
          </AsyncButton>
        )}
        <Button size="xs" variant="ghost" onClick={() => queue.decide('skip', id)}>
          {t('fs.skip')}
        </Button>
      </>
    );
  if (finished(row) || status === 'stopping' || status === 'finishing') return null;
  return (
    <>
      {status === 'waiting' && (
        <Button variant="ghost" size="xs" onClick={() => queue.prioritize(id)}>
          {t('fs.queueFirst')}
        </Button>
      )}
      {pausable(row) && (
        <Button variant="outline" size="xs" onClick={() => queue.pause(id)}>
          {t('fs.uploadPause')}
        </Button>
      )}
      {(status === 'paused' || (status === 'failed' && row.retry !== 'disabled')) && (
        <Button size="xs" variant="outline" onClick={() => queue.start(status, id)}>
          {t(
            status === 'paused'
              ? 'fs.uploadContinue'
              : row.retry === 'restart'
                ? 'fs.uploadRestart'
                : 'fs.queueRetry',
          )}
        </Button>
      )}
      <AsyncButton
        variant="ghost"
        size="xs"
        onClick={() => queue.remove(id)}
        confirm={
          row.canDiscard && row.loaded > 0
            ? {
                title: t('fs.discardUpload'),
                description: t('fs.discardUploadHint', { name: row.name }),
                destructive: true,
              }
            : undefined
        }
      >
        {t(row.retry === 'disabled' ? 'common.close' : 'common.cancel')}
      </AsyncButton>
    </>
  );
}

function ConfirmedProgress({ rows }: { rows: UploadRow[] }) {
  const { t, locale } = useI18n();
  let total = 0;
  let confirmed = 0;
  let speed = 0;
  for (const row of rows) {
    if (row.status === 'skipped') continue;
    total += row.size;
    confirmed += row.confirmed;
    if (row.status === 'sending') speed += row.speed;
  }
  if (!total) return null;
  const percentage = Math.floor((confirmed / total) * 1000) / 10;
  const label = t('fs.uploadConfirmed');
  return (
    <div className="shrink-0 space-y-1.5 px-5 pb-3 text-xs tabular-nums">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted-foreground">{label}</span>
        <span
          title={confirmed.toLocaleString(locale) + ' / ' + total.toLocaleString(locale) + ' B'}
        >
          {formatBytes(confirmed)} / {formatBytes(total)}
        </span>
        <span className="ml-auto font-medium">{percentage}%</span>
        {speed > 0 && <span className="text-muted-foreground">{formatSpeed(speed)}</span>}
      </div>
      <progress
        className="block h-1.5 w-full accent-primary"
        aria-label={label}
        max={total}
        value={confirmed}
      />
    </div>
  );
}

const Entry = memo(function Entry({ row }: { row: UploadRow }) {
  const { t } = useI18n();
  const { status, loaded, name, existing } = row;
  const sending = status === 'sending';
  const eta = sending && row.speed > 0 ? Math.ceil((row.size - loaded) / row.speed) : 0;
  const showProgress =
    row.fileCount === undefined && (moving(row) || status === 'paused' || status === 'failed');
  const warning = status === 'failed' || status === 'conflict';
  return (
    <li className="min-w-0 space-y-2 px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-56">
          <div className="truncate font-medium" title={name}>
            {name}
          </div>
          {row.fileCount !== undefined && (
            <div className="text-xs text-muted-foreground">
              {t('fs.folder')} · {t('fs.uploadFileCount', { count: row.fileCount })}
            </div>
          )}
          <div className="truncate font-mono text-xs text-muted-foreground" title={row.directory}>
            {row.directory}
          </div>
        </div>
        <span
          className={cn(
            'inline-flex items-center gap-1 text-xs',
            warning ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {status === 'done' && (
            <CheckCircle className="size-4 text-emerald-600 dark:text-emerald-400" />
          )}
          {warning && <WarningCircle className="size-4" />}
          {t(uploadStatusKeys[status])}
        </span>
      </div>
      {showProgress && (
        <progress
          max={Math.max(row.size, 1)}
          value={loaded}
          className="block h-1.5 w-full accent-primary"
          aria-label={name}
        />
      )}
      {row.error && <div className="break-words text-sm text-destructive">{row.error}</div>}
      {existing && (
        <div className="text-xs text-muted-foreground">
          {existing.is_dir
            ? t('fs.uploadDirectory')
            : t('fs.queueExisting', {
                size: formatBytes(existing.size),
                time: formatTimestamp(existing.modified),
              })}
        </div>
      )}
      {status === 'conflict' && row.canDiscard && row.confirmed === row.size && (
        <div className="text-xs text-foreground">{t('fs.keepParts')}</div>
      )}
      {row.alternative && (
        <div className="break-all text-xs text-muted-foreground">
          {t('fs.queueAlternative', { name: row.alternative })}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground">
          <span>
            {(sending || status === 'finishing') &&
              loaded > row.confirmed &&
              t('fs.uploadSent') + ' '}
            {showProgress ? formatBytes(loaded) + ' / ' : ''}
            {formatBytes(row.size)}
          </span>
          {row.chunked && sending && row.confirmed < loaded && (
            <span>
              {t('fs.uploadConfirmed')} {formatBytes(row.confirmed)}
            </span>
          )}
          {row.expiresAt &&
            (status === 'paused' || status === 'failed' || status === 'conflict') && (
              <span>{t('fs.uploadExpires', { time: formatTimestamp(row.expiresAt) })}</span>
            )}
          {row.speed > 0 && sending && <span>{formatSpeed(row.speed)}</span>}
          {eta > 1 && <span>{t('fs.uploadRemaining', { time: formatRemaining(eta) })}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Actions row={row} />
        </div>
      </div>
    </li>
  );
});

export default function UploadWindow({ rows }: { rows: UploadRow[] }) {
  const queue = useUploadQueue();
  const { t } = useI18n();
  const review = rows.filter((row) => row.status === 'conflict' || row.status === 'failed');
  const complete = rows.filter(finished);
  const [filter, setFilter] = useState<'all' | 'review' | 'done'>(review.length ? 'review' : 'all');
  const [page, setPage] = useState(0);
  const [settings, setSettings] = useState(false);
  const current =
    (filter === 'review' && !review.length) || (filter === 'done' && !complete.length)
      ? 'all'
      : filter;
  const filtered = current === 'all' ? rows : current === 'review' ? review : complete;
  const last = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const index = Math.min(page, last);
  const section = filtered.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE);
  const conflicts = review.filter((row) => row.status === 'conflict');
  const replacements = new Map<number, string>();
  for (const row of conflicts) {
    if (row.existing?.revision && !row.existing.is_dir)
      replacements.set(row.id, row.existing.revision);
  }
  return (
    <>
      <ConfirmedProgress rows={rows} />
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-4 pb-2">
        {(
          [
            ['all', 'fs.queueAll', rows.length],
            ['review', 'fs.queueReview', review.length],
            ['done', 'fs.queueDone', complete.length],
          ] as const
        ).map(([value, label, n]) => (
          <Button
            key={value}
            disabled={!n}
            aria-pressed={current === value}
            variant={current === value ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => {
              setPage(0);
              setFilter(value);
            }}
          >
            {t(label)} <span className="text-muted-foreground">{n}</span>
          </Button>
        ))}
        {!!complete.length && (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            onClick={() => queue.clearFinished()}
          >
            {t('fs.queueClear')}
          </Button>
        )}
      </div>
      <div className="min-h-0 overflow-y-auto">
        <div className="flex flex-wrap items-center gap-1 bg-muted/30 px-4 py-2">
          {rows.some(pausable) && (
            <Button variant="outline" size="xs" onClick={() => queue.pause()}>
              {t('fs.queuePauseAll')}
            </Button>
          )}
          {rows.some((row) => row.status === 'paused') && (
            <Button variant="outline" size="xs" onClick={() => queue.start('paused')}>
              {t('fs.queueResumeAll')}
            </Button>
          )}
          {review.some((row) => row.status === 'failed' && !row.retry) && (
            <Button variant="outline" size="xs" onClick={() => queue.start('failed')}>
              {t('fs.retryFailed')}
            </Button>
          )}
          {conflicts.length > 1 && (
            <>
              {conflicts.every((r) => r.alternative) && (
                <Button size="xs" variant="outline" onClick={() => queue.decide('rename')}>
                  {t('fs.queueRenameAll')}
                </Button>
              )}
              {replacements.size > 1 && (
                <AsyncButton
                  size="xs"
                  variant="outline"
                  confirm={{
                    title: t('fs.queueReplaceAll', { count: replacements.size }),
                    description: t('fs.queueReplaceHint'),
                    confirmText: t('fs.replace'),
                    destructive: true,
                  }}
                  onClick={async () => queue.decide('replace', replacements)}
                >
                  {t('fs.queueReplaceAll', { count: replacements.size })}
                </AsyncButton>
              )}
              <Button size="xs" variant="ghost" onClick={() => queue.decide('skip')}>
                {t('fs.skip')} ({conflicts.length})
              </Button>
            </>
          )}
          <Button
            size="xs"
            variant="ghost"
            aria-haspopup="dialog"
            onClick={() => setSettings(true)}
          >
            <SlidersHorizontal />
            {t('fs.uploadConcurrency')}
          </Button>
          {settings && <UploadSettingsDialog close={() => setSettings(false)} />}
          <p className="w-full text-xs text-muted-foreground">
            {rows.some((r) => r.status === 'paused' && r.loaded > 0)
              ? t('fs.uploadPaused')
              : t('fs.queueHint')}
          </p>
        </div>
        <ul key={current + index} className="divide-y">
          {section.map((row) => (
            <Entry key={row.id} row={row} />
          ))}
        </ul>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3">
        {last > 0 && (
          <>
            <Button
              size="icon-xs"
              variant="outline"
              disabled={!index}
              aria-label={t('common.previousPage')}
              onClick={() => setPage(index - 1)}
            >
              <CaretLeft />
            </Button>
            <span className="text-xs tabular-nums">
              {index + 1} / {last + 1}
            </span>
            <Button
              size="icon-xs"
              variant="outline"
              disabled={index >= last}
              aria-label={t('common.nextPage')}
              onClick={() => setPage(index + 1)}
            >
              <CaretRight />
            </Button>
          </>
        )}
        <Button className="ml-auto" size="sm" variant="outline" onClick={() => queue.show(false)}>
          {rows.some(moving) ? t('apps.runInBackground') : t('common.close')}
        </Button>
      </div>
    </>
  );
}
