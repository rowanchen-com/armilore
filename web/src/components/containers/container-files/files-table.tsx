import {
  ArrowDown,
  ArrowUp,
  ArrowsDownUp,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  File,
  FileText,
  Folder,
  HardDrives,
  LinkSimple,
  LockKey,
  Trash,
} from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import type { ContainerEntry } from '@/lib/docker/files';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Directory } from './use-directory';

interface Props {
  directory: Directory;
  open: (entry: ContainerEntry) => void;
  remove: (entries: ContainerEntry[]) => void;
  download: (entry: ContainerEntry) => void;
}

const icons = { dir: Folder, file: FileText, link: LinkSimple, other: File };
const columns = [
  ['name', 'common.name', ''],
  ['size', 'fs.size', 'w-24 sm:w-28'],
  ['mode', 'fs.mode', 'hidden w-24 md:table-cell'],
  ['modified', 'fs.modified', 'hidden w-48 lg:table-cell'],
] as const;

export function FilesTable({ directory, open, remove, download }: Props) {
  const { t } = useI18n();
  const { rows, loading, calculate, measuring } = directory;
  const {
    sort,
    changeSort,
    selection,
    checked,
    selectPage,
    visible,
    start,
    total,
    previous,
    next,
  } = rows;
  return (
    <>
      <div
        key={directory.path + '-' + start}
        className="min-h-0 flex-1 overflow-y-auto [&>[data-slot=table-container]]:overflow-visible"
      >
        <Table className="table-fixed [&_td]:px-2 [&_td]:py-1.5 sm:[&_td]:px-3 [&_th]:bg-muted [&_th]:px-2 sm:[&_th]:px-3">
          <TableHeader className="sticky top-0 z-10">
            <TableRow>
              <TableHead className="w-8">
                <NativeInput
                  type="checkbox"
                  className="cursor-pointer accent-primary"
                  aria-label={t('fs.selectPage')}
                  title={t('fs.selectPage')}
                  checked={!!visible.length && checked === visible.length}
                  disabled={!visible.length}
                  ref={(el) => {
                    if (el) el.indeterminate = checked > 0 && checked < visible.length;
                  }}
                  onChange={(e) => selectPage(e.target.checked)}
                />
              </TableHead>
              {columns.map(([key, label, width]) => {
                const active = key === sort.key;
                const Icon = active ? (sort.descending ? ArrowDown : ArrowUp) : ArrowsDownUp;
                return (
                  <TableHead
                    key={key}
                    className={width}
                    aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
                  >
                    <button
                      type="button"
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-1 hover:text-primary',
                        active && 'text-foreground',
                      )}
                      onClick={() => changeSort(key)}
                    >
                      {t(label)}
                      <Icon className="size-3.5" />
                    </button>
                  </TableHead>
                );
              })}
              <TableHead className="hidden w-32 xl:table-cell">UID / GID</TableHead>
              <TableHead className="w-26 text-right sm:w-32">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!visible.length && (
              <TableRow>
                <TableCell colSpan={7} className="h-36 text-center text-muted-foreground">
                  {loading ? <Spinner className="mx-auto size-5" /> : t('common.empty')}
                </TableCell>
              </TableRow>
            )}
            {visible.map((entry) => {
              const Icon = icons[entry.kind];
              const selected = selection.has(entry.path);
              const measured = rows.sizes.get(entry.path);
              const canOpen = entry.is_dir || entry.kind === 'file';
              return (
                <TableRow key={entry.path} data-state={selected ? 'selected' : undefined}>
                  <TableCell>
                    <NativeInput
                      type="checkbox"
                      checked={selected}
                      aria-label={entry.name}
                      className="cursor-pointer accent-primary"
                      onChange={(e) =>
                        rows.select(entry.path, (e.nativeEvent as MouseEvent).shiftKey, true)
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Icon
                        aria-label={entry.kind === 'link' ? t('containers.filesLink') : undefined}
                        className={cn(
                          'size-4.5 shrink-0 text-muted-foreground',
                          entry.is_dir && 'text-primary',
                        )}
                        weight={entry.is_dir ? 'duotone' : 'regular'}
                      />
                      {canOpen ? (
                        <button
                          className="min-w-0 cursor-pointer truncate text-left whitespace-pre hover:text-primary hover:underline"
                          title={entry.path}
                          onClick={(e) =>
                            e.shiftKey || e.ctrlKey || e.metaKey
                              ? rows.select(entry.path, e.shiftKey, e.ctrlKey || e.metaKey)
                              : open(entry)
                          }
                        >
                          <bdi>{entry.name}</bdi>
                        </button>
                      ) : (
                        <span className="truncate whitespace-pre" title={entry.path}>
                          <bdi>{entry.name}</bdi>
                        </span>
                      )}
                      {entry.mounted && !directory.listing?.mounted && (
                        <span title={t('containers.filesMounted')}>
                          <HardDrives
                            aria-label={t('containers.mountpoint')}
                            className="size-4 text-primary"
                          />
                        </span>
                      )}
                      {entry.protected && (
                        <span title={t('containers.filesProtected')}>
                          <LockKey
                            aria-label={t('containers.filesProtected')}
                            className="size-3.5 text-muted-foreground"
                          />
                        </span>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground md:hidden">
                      {entry.mode} · {entry.uid}/{entry.gid}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap tabular-nums">
                    {entry.is_dir ? (
                      measuring.has(entry.path) ? (
                        <Spinner />
                      ) : (
                        <button
                          className="max-w-full cursor-pointer truncate text-primary hover:underline"
                          onClick={() => calculate(entry)}
                          title={t('fsx.dirSize')}
                        >
                          {measured ? formatBytes(measured.bytes) : t('fsx.dirSize')}
                        </button>
                      )
                    ) : entry.kind === 'file' ? (
                      formatBytes(entry.size)
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell
                    className="hidden font-mono text-xs md:table-cell"
                    title={entry.uid + ' / ' + entry.gid}
                  >
                    {entry.mode}
                  </TableCell>
                  <TableCell className="hidden text-xs whitespace-nowrap tabular-nums lg:table-cell">
                    {formatTimestamp(entry.modified)}
                  </TableCell>
                  <TableCell
                    className="hidden truncate font-mono text-xs xl:table-cell"
                    title={entry.uid + ' / ' + entry.gid}
                  >
                    {entry.uid} / {entry.gid}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-0.5 sm:gap-1">
                      <CopyButton text={entry.path} size="icon-xs" variant="ghost" />
                      {entry.kind === 'file' && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          title={t('fs.download')}
                          aria-label={t('fs.download')}
                          onClick={() => download(entry)}
                        >
                          <DownloadSimple />
                        </Button>
                      )}
                      {!entry.protected && entry.kind !== 'other' && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          className="hover:text-destructive"
                          title={t('common.delete')}
                          aria-label={t('common.delete')}
                          onClick={() => remove([entry])}
                        >
                          <Trash />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground tabular-nums">
        <span aria-live="polite">
          {t('fs.range', { first: total ? start + 1 : 0, last: start + visible.length, total })}
        </span>
        {(previous || next) && (
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="icon-xs"
              aria-label={t('common.previousPage')}
              disabled={!previous}
              onClick={previous}
            >
              <CaretLeft />
            </Button>
            <Button
              variant="outline"
              size="icon-xs"
              aria-label={t('common.nextPage')}
              disabled={!next}
              onClick={next}
            >
              <CaretRight />
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
