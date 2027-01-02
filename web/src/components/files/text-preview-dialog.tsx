import { useMemo } from 'react';
import {
  CaretDoubleLeft,
  CaretDoubleRight,
  CaretLeft,
  CaretRight,
  PencilSimple,
} from '@phosphor-icons/react';
import { LogTerminalViewer } from '@/components/logs/log-terminal-viewer';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import { DownloadButton } from '@/components/common/download-button';
import { toast } from 'sonner';
import { download } from '@/lib/files/download';
import { isLog } from './file-kind';
import { TextPosition } from './text-position';
import { useTextFind } from './use-text-find';
import { useTextWindow } from './use-text-window';
import type { FileEntry, PreviewPosition } from './types';

interface Props {
  entry: FileEntry;
  reading: boolean;
  onClose: () => void;
  onEdit: (position: PreviewPosition) => void;
}

export function TextPreviewDialog({ entry, reading, onClose, onEdit }: Props) {
  const { t, locale } = useI18n();
  const {
    page,
    go: navigate,
    following,
    follow: setFollow,
    loading,
    message,
    show,
  } = useTextWindow(entry.path, isLog(entry.name));
  const lines = useMemo(() => {
    if (!page?.content) return [];
    const rows = page.content.split(/\r?\n/);
    if (rows.at(-1) === '') rows.pop();
    return rows;
  }, [page]);
  const source = page ? { ...entry, size: page.size, revision: page.revision } : entry;
  const busy = loading || reading;
  const find = useTextFind({
    path: entry.path,
    page,
    disabled: busy,
    pause: () => setFollow(false),
    show,
  });
  function go(action: Parameters<typeof navigate>[0]) {
    find.reset();
    navigate(action);
  }
  function follow(active: boolean) {
    if (active) find.close();
    setFollow(active);
  }
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="flex max-h-[92dvh] max-w-6xl flex-col gap-3 [&>:not([data-log-viewer])]:shrink-0"
        onEscapeKeyDown={(e) => {
          if (find.active) {
            e.preventDefault();
            find.close();
          }
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            find.open();
          } else if (event.key === 'F3') {
            event.preventDefault();
            if (find.active) void find.navigate(event.shiftKey ? -1 : 1);
            else find.open();
          }
        }}
      >
        <DialogHeader className="mb-0">
          <DialogTitle className="flex min-w-0 flex-wrap items-center gap-2">
            {t('fs.textPreview')}
            {busy && <Spinner className="size-4" />}
            {page && (
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {t('fs.byteRange', {
                  from: (page.end > page.start ? page.start + 1 : 0).toLocaleString(locale),
                  to: page.end.toLocaleString(locale),
                  total: page.snapshot.toLocaleString(locale),
                })}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="truncate font-mono text-xs" title={entry.path}>
            {entry.path}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['head', 'fs.fileStart', CaretDoubleLeft, false],
                ['previous', 'common.previousPage', CaretLeft, !page?.start],
                ['next', 'common.nextPage', CaretRight, !page || page.end >= page.snapshot],
                ['tail', 'fs.fileEnd', CaretDoubleRight, false],
              ] as const
            ).map(([action, label, Icon, disabled]) => (
              <Button
                key={action}
                variant="outline"
                size="sm"
                disabled={busy || disabled}
                onClick={() => go(action)}
              >
                <Icon />
                {t(label)}
              </Button>
            ))}
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-sm sm:ml-auto">
            <NativeInput
              type="checkbox"
              className="accent-primary"
              disabled={reading}
              checked={following}
              onChange={(event) => follow(event.target.checked)}
            />
            {t('logs.follow')}
          </label>
          {page && page.size <= page.edit_limit && !message && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                find.close();
                follow(false);
                onEdit({ at: page.start, revision: page.revision, highlight: find.highlight });
              }}
            >
              <PencilSimple />
              {t('fs.editFull')}
            </Button>
          )}
        </div>
        {message && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive"
          >
            {message}
            {!page && (
              <DownloadButton
                variant="outline"
                size="sm"
                source={source}
                label={t('fs.downloadFull')}
              />
            )}
          </div>
        )}
        {page && (
          <LogTerminalViewer
            mode="plain"
            externalFind={find}
            filename={entry.name}
            lines={lines}
            size={page.size}
            copyContent={page.content}
            downloadFile={() =>
              void download(source, t).catch((err: Error) => toast.error(err.message))
            }
            pagePosition={page.position}
            follow={following}
            emptyText={t('fs.emptyFile')}
            fill
          />
        )}
        {page && (page.start > 0 || page.end < page.snapshot) && (
          <TextPosition
            page={page}
            start={find.highlight?.start ?? page.target ?? page.start}
            disabled={busy}
            pause={() => {
              if (following) follow(false);
            }}
            seek={go}
          />
        )}
        {page &&
          (page.partial ||
            page.size > page.edit_limit ||
            page.replaced ||
            page.size > page.snapshot) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {page.partial && <span>{t('fs.partialLine')}</span>}
              {page.size > page.edit_limit && (
                <span>{t('fs.editLimit', { size: formatBytes(page.edit_limit, 0) })}</span>
              )}
              {page.replaced && <span role="status">{t('fs.logReplaced')}</span>}
              {page.size > page.snapshot && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => go('tail')}
                  className="cursor-pointer text-primary hover:underline"
                >
                  {t('fs.appended', { size: formatBytes(page.size - page.snapshot) })}
                </button>
              )}
            </div>
          )}
      </DialogContent>
    </Dialog>
  );
}
