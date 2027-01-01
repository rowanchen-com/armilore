import { useCallback, useState } from 'react';
import { ArrowsClockwise, CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Sha256Field } from '@/components/common/sha256-field';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { getCachedResponse } from '@/lib/query-cache';
import { cn } from '@/lib/utils';
import { expectedSha256 } from '@/lib/files/checksum';
import { DownloadButton } from '@/components/common/download-button';
import type { FileEntry } from './types';
import type { MeasuredSize } from './use-file-list';
import { useInspection, type Properties } from './use-inspection';

interface Props {
  entry: FileEntry;
  cached?: MeasuredSize | null;
  measure: (entry: FileEntry, size: MeasuredSize, explicit: boolean) => void;
  onClose: () => void;
}

function symbolicMode(info: Properties) {
  const mode = Number.parseInt(info.mode || '0', 8);
  const chars = [...'rwxrwxrwx'].map((letter, i) => (mode & (1 << (8 - i)) ? letter : '-'));
  for (const [bit, index, flag] of [
    [0o4000, 2, 's'],
    [0o2000, 5, 's'],
    [0o1000, 8, 't'],
  ] as const) {
    if (mode & bit) chars[index] = chars[index] === 'x' ? flag : flag.toUpperCase();
  }
  return (info.is_dir ? 'd' : '-') + chars.join('');
}

export function FilePropertiesDialog({ entry, cached, measure, onClose }: Props) {
  const { t } = useI18n();
  const path = '/files/properties?path=' + encodeURIComponent(entry.path);
  const [info, setInfo] = useState(() => getCachedResponse<Properties>(path));
  const load = useCallback(
    async (read: PollFetcher) => {
      setInfo(await read<Properties>(path));
    },
    [path],
  );
  const { loading, loadError, refresh } = usePolling(load, {
    trackProgress: false,
    pollMs: 0,
    delayMs: 0,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <span className="shrink-0">{t('fs.properties')}</span>
            <span className="truncate text-sm font-normal text-muted-foreground" title={entry.name}>
              {entry.name}
            </span>
          </DialogTitle>
          <div className="flex min-w-0 items-center gap-1">
            <DialogDescription className="max-h-20 select-text overflow-auto break-all font-mono text-xs">
              {entry.path}
            </DialogDescription>
            <CopyButton text={entry.path} size="icon-xs" variant="ghost" className="shrink-0" />
          </div>
        </DialogHeader>
        {!info && (loading || !loadError) ? (
          <div className="flex min-h-[min(40dvh,18rem)] flex-col gap-2 text-sm">
            <div className="flex justify-between">
              <span>{t('fs.entryType')}</span>
              <span>{t(entry.is_dir ? 'fs.folder' : 'fs.file')}</span>
            </div>
            <div className="flex justify-between">
              <span>{t('fs.modified')}</span>
              <span>{formatTimestamp(entry.modified)}</span>
            </div>
            <Spinner className="m-auto size-5" />
          </div>
        ) : loadError || !info ? (
          <div className="space-y-3">
            <p role="alert" className="break-words text-sm text-destructive">
              {loadError}
            </p>
            <Button variant="outline" onClick={refresh}>
              {t('common.refresh')}
            </Button>
          </div>
        ) : (
          <Details
            key={info.revision}
            info={info}
            cached={entry.modified === info.modified ? cached : undefined}
            measure={measure}
            refresh={refresh}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Details({
  info,
  cached,
  measure,
  refresh,
}: Pick<Props, 'cached' | 'measure'> & {
  info: Properties;
  refresh: () => void;
}) {
  const { t, locale } = useI18n();
  const [input, setInput] = useState('');
  const { start, stop, progress, error, size, digest, changed } = useInspection(info, measure);
  const expected = expectedSha256(input);
  const matches = expected === digest;
  const isDir = info.is_dir;
  const counts = isDir && !changed ? (progress ?? size ?? cached) : null;
  const bytes = isDir ? counts?.bytes : info.size;
  const allocated = isDir ? counts?.allocated : info.allocated;
  const partial = isDir && (counts?.truncated || progress) ? '≥ ' : '';
  const percent =
    progress && info.size ? Math.min(99, Math.floor((100 * progress.bytes) / info.size)) : 0;
  const volume = (n: number) =>
    partial + formatBytes(n) + (n >= 1024 ? ' (' + n.toLocaleString(locale) + ' B)' : '');
  return (
    <div className="min-w-0 space-y-4 text-sm">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 tabular-nums [&>dt]:text-muted-foreground [&>dd]:break-all [&>dd]:text-right">
        <dt>{t('fs.entryType')}</dt>
        <dd>
          {t(isDir ? 'fs.folder' : 'fs.file')}
          {info.name.startsWith('.') && ' · ' + t('fs.hiddenItem')}
        </dd>
        {info.mime && (
          <>
            <dt>MIME</dt>
            <dd>{info.mime}</dd>
          </>
        )}
        <dt>{t('fs.size')}</dt>
        <dd>{bytes == null ? '—' : volume(bytes)}</dd>
        {allocated != null && (
          <>
            <dt>{t('fs.allocated')}</dt>
            <dd>{volume(allocated)}</dd>
          </>
        )}
        {counts && (
          <>
            <dt>{t('fsx.sizeFiles')}</dt>
            <dd>
              {partial}
              {counts.files.toLocaleString(locale)}
            </dd>
            <dt>{t('fsx.sizeDirs')}</dt>
            <dd>
              {partial}
              {counts.dirs.toLocaleString(locale)}
            </dd>
          </>
        )}
        {info.links != null && info.links > 1 && (
          <>
            <dt>{t('fs.links')}</dt>
            <dd>{info.links}</dd>
          </>
        )}
        {info.uid != null && (
          <>
            <dt>{t('fs.mode')}</dt>
            <dd className="font-mono">
              {symbolicMode(info)} ({info.mode})
            </dd>
            <dt>UID / GID</dt>
            <dd>
              {info.owner ? info.owner + ' (' + info.uid + ')' : info.uid} /{' '}
              {info.group ? info.group + ' (' + info.gid + ')' : info.gid}
            </dd>
          </>
        )}
        {info.created != null && (
          <>
            <dt>{t('common.created')}</dt>
            <dd>{formatTimestamp(info.created)}</dd>
          </>
        )}
        <dt>{t('fs.modified')}</dt>
        <dd>{formatTimestamp(info.modified)}</dd>
      </dl>
      <div className="space-y-3 border-t pt-3">
        {isDir ? (
          <div className="text-xs text-muted-foreground">
            {t('fs.sizeScope')}
            {counts?.truncated && (
              <p role="status" className="mt-1 font-medium text-foreground">
                {t('fs.partial')}
              </p>
            )}
            {!!counts?.skipped && <p>{t('fs.sizeSkipped', { count: counts.skipped })}</p>}
          </div>
        ) : (
          <>
            <Sha256Field value={input} onChange={setInput} />
            {digest && !progress && (
              <div className="space-y-2">
                <div className="flex items-start gap-2 rounded-md bg-muted/60 p-2">
                  <code className="min-w-0 flex-1 select-all break-all text-xs leading-5">
                    {digest}
                  </code>
                  <CopyButton text={digest} size="icon-xs" variant="ghost" className="shrink-0" />
                </div>
                {expected && (
                  <p
                    role="status"
                    className={cn(
                      'flex items-center gap-1.5 font-medium',
                      matches ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive',
                    )}
                  >
                    {matches ? (
                      <CheckCircle className="size-4" />
                    ) : (
                      <WarningCircle className="size-4" />
                    )}
                    {t(matches ? 'fs.digestMatches' : 'fs.digestDiffers')}
                  </p>
                )}
              </div>
            )}
          </>
        )}
        {!!progress && !isDir && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs tabular-nums">
              <span>
                {formatBytes(progress.bytes)} / {formatBytes(info.size)}
              </span>
              <span>{percent}%</span>
            </div>
            <div
              role="progressbar"
              aria-label={t('fs.checksum')}
              aria-valuenow={percent}
              className="h-1.5 overflow-hidden rounded bg-muted"
            >
              <div
                className="h-full bg-primary motion-safe:transition-[width]"
                style={{ width: percent + '%' }}
              />
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="break-words text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={refresh} disabled={!!progress}>
            <ArrowsClockwise />
            {t('common.refresh')}
          </Button>
          {!isDir && !changed && <DownloadButton variant="outline" size="sm" source={info} />}
          {progress ? (
            <Button size="sm" className="ml-auto" variant="outline" onClick={stop}>
              <Spinner className="size-4" />
              {t('common.cancel')}
            </Button>
          ) : (
            !changed && (
              <Button
                size="sm"
                className="ml-auto"
                disabled={expected === null}
                onClick={() => void start()}
              >
                {t(isDir ? 'fs.fullSize' : 'fs.calculateDigest')}
              </Button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
