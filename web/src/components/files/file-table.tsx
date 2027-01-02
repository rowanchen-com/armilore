import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { ContextMenu } from 'radix-ui';
import { toast } from 'sonner';
import {
  Archive,
  PushPin,
  TerminalWindow,
  ArrowsClockwise,
  FolderPlus,
  FilePlus,
  UploadSimple,
  ArrowDown,
  ArrowUp,
  ArrowsDownUp,
  ArrowsOutCardinal,
  CaretLeft,
  CaretRight,
  Info,
  ClipboardText,
  Copy,
  DotsThree,
  DownloadSimple,
  Eye,
  FileArchive,
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  LinkSimple,
  LockKey,
  PencilSimple,
  Scissors,
  Trash,
} from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { DownloadButton } from '@/components/common/download-button';
import { download } from '@/lib/files/download';
import { fileKind, preferReader } from './file-kind';
import { copyText } from '@/lib/clipboard';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { MessageKey } from '@/lib/i18n';
import type { FileEntry, TransferAction } from './types';
import type { FileSort, useFileList } from './use-file-list';
import { CurrentDirectorySize, DirectorySize } from './directory-size';

interface FileActions {
  create: () => void;
  mkdir: () => void;
  upload: () => void;
  terminal: () => void;
  refresh: () => void;
  open: (entry: FileEntry) => void;
  favorite?: (entry: FileEntry) => { pinned: boolean; toggle: () => void };
  openTab: (path: string) => void;
  preview: (entry: FileEntry) => void;
  rename: (entry: FileEntry) => void;
  remove: (items: FileEntry[]) => void;
  transfer: (action: TransferAction, entry: FileEntry) => void;
  mark: (action: TransferAction, items: FileEntry[]) => void;
  paste?: () => void;
  compress: (entries: FileEntry[]) => void;
  extract: (entry: FileEntry) => void;
  permissions?: (items: FileEntry[]) => void;
  details: (entry: FileEntry) => void;
  share: (entry: FileEntry) => void;
}

function entryIcon(entry: FileEntry) {
  if (entry.is_dir) return <Folder weight="duotone" className="size-[18px] text-primary" />;
  if (fileKind(entry) === 'archive')
    return <FileArchive className="size-[18px] text-amber-700 dark:text-amber-400" />;
  if (fileKind(entry) === 'image')
    return <FileImage className="size-[18px] text-teal-700 dark:text-teal-400" />;
  if (/\.(?:html?|css|php|[jt]sx?|json|ya?ml|toml|conf|ini|rs|py|sh|sql)$/i.test(entry.name))
    return <FileCode className="size-[18px] text-sky-700 dark:text-sky-400" />;
  return <FileText className="size-[18px] text-muted-foreground" />;
}

function FileMenu({
  items,
  actions,
  context = false,
}: {
  items: FileEntry[];
  actions: FileActions;
  context?: boolean;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const entry = items.length === 1 ? items[0] : undefined;
  const favorite = entry?.is_dir ? actions.favorite?.(entry) : undefined;
  const Item = context ? ContextMenu.Item : DropdownMenuItem;
  const Separator = context ? ContextMenu.Separator : DropdownMenuSeparator;
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  async function copyPaths() {
    if (await copyText(items.map((row) => row.path).join('\n'))) toast.success(t('common.copied'));
    else toast.error(t('common.copyFailed'));
  }
  return (
    <>
      {!entry && (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          {t('fsx.batchSelected', { count: items.length })}
        </p>
      )}
      {entry && (
        <Item onSelect={() => actions.open(entry)}>
          <span>
            {entryIcon(entry)}
            {t(
              fileKind(entry) === 'text'
                ? preferReader(entry)
                  ? 'fs.textPreview'
                  : 'common.edit'
                : 'fs.open',
            )}
          </span>
          <kbd>Enter</kbd>
        </Item>
      )}
      {entry?.is_dir && (
        <Item onSelect={() => actions.openTab(entry.path)}>
          <span>
            <FolderOpen />
            {t('fs.openInTab')}
          </span>
          <kbd>{mod}Enter</kbd>
        </Item>
      )}
      {entry?.is_dir && (
        <Item onSelect={() => navigate('/terminal?cwd=' + encodeURIComponent(entry.path))}>
          <span>
            <TerminalWindow />
            {t('term.openHere')}
          </span>
          <kbd>Alt+Shift+T</kbd>
        </Item>
      )}
      {favorite && (
        <Item onSelect={favorite.toggle}>
          <span>
            <PushPin weight={favorite.pinned ? 'fill' : 'regular'} />
            {t(favorite.pinned ? 'fsx.unpinFavorite' : 'fsx.pinFavorite')}
          </span>
        </Item>
      )}
      {entry && fileKind(entry) === 'text' && !preferReader(entry) && (
        <Item onSelect={() => actions.preview(entry)}>
          <span>
            <Eye />
            {t('fs.textPreview')}
          </span>
        </Item>
      )}
      {entry && (
        <Item onSelect={() => actions.rename(entry)}>
          <span>
            <PencilSimple />
            {t('fs.rename')}
          </span>
          <kbd>F2</kbd>
        </Item>
      )}
      <Item onSelect={() => actions.mark('copy', items)}>
        <span>
          <Copy />
          {t('common.copy')}
        </span>
        <kbd>{mod}C</kbd>
      </Item>
      <Item onSelect={() => actions.mark('move', items)}>
        <span>
          <Scissors />
          {t('fs.cut')}
        </span>
        <kbd>{mod}X</kbd>
      </Item>
      {actions.paste && (
        <Item onSelect={actions.paste}>
          <span>
            <ClipboardText />
            {t('fs.paste')}
          </span>
          <kbd>{mod}V</kbd>
        </Item>
      )}
      <Item onSelect={() => actions.compress(items)}>
        <span>
          <FileArchive />
          {t('fs.compress')}
        </span>
      </Item>
      {entry && !entry.is_dir && (
        <Item
          onSelect={() => void download(entry, t).catch((err: Error) => toast.error(err.message))}
        >
          <span>
            <DownloadSimple />
            {t('fs.download')}
          </span>
        </Item>
      )}
      {entry && !entry.is_dir && entry.revision && (
        <Item onSelect={() => actions.share(entry)}>
          <span>
            <LinkSimple />
            {t('fs.share')}
          </span>
        </Item>
      )}
      <Item onSelect={() => void copyPaths()}>
        <span>
          <LinkSimple />
          {t('fs.copyPath')}
        </span>
      </Item>
      {entry && (
        <>
          <Separator />
          <Item onSelect={() => actions.transfer('copy', entry)}>
            <span>
              <Copy />
              {t('fs.copyTo')}
            </span>
          </Item>
          <Item onSelect={() => actions.transfer('move', entry)}>
            <span>
              <ArrowsOutCardinal />
              {t('fs.moveTo')}
            </span>
          </Item>
          {entry.is_dir && (
            <Item
              onSelect={() =>
                void navigate(
                  '/backups?' + new URLSearchParams({ tab: 'objects', directory: entry.path }),
                )
              }
            >
              <span>
                <Archive />
                {t('bk.backupDirectory')}
              </span>
            </Item>
          )}
          {fileKind(entry) === 'archive' && (
            <Item onSelect={() => actions.extract(entry)}>
              <span>
                <FileArchive />
                {t('fs.unpack')}
              </span>
            </Item>
          )}
          <Item onSelect={() => actions.details(entry)}>
            <span>
              <Info />
              {t('fs.properties')}
            </span>
            <kbd>Alt+Enter</kbd>
          </Item>
        </>
      )}
      {actions.permissions && (
        <Item onSelect={() => actions.permissions?.(items)}>
          <span>
            <LockKey />
            {t('fsx.recursivePerms')}
          </span>
        </Item>
      )}
      <Separator />
      <Item className="text-destructive" onSelect={() => actions.remove(items)}>
        <span>
          <Trash />
          {t('fs.delete')}
        </span>
        <kbd>Del</kbd>
      </Item>
    </>
  );
}

const columns: [FileSort, MessageKey][] = [
  ['name', 'common.name'],
  ['size', 'fs.size'],
  ['mode', 'fs.mode'],
  ['modified', 'fs.modified'],
];
const menuStyle =
  'min-w-52 [&_[role=menuitem]]:flex [&_[role=menuitem]]:cursor-pointer [&_[role=menuitem]]:items-center [&_[role=menuitem]]:justify-between [&_[role=menuitem]]:gap-6 [&_[role=menuitem]]:rounded-sm [&_[role=menuitem]]:px-2.5 [&_[role=menuitem]]:py-1.5 [&_[role=menuitem]]:text-sm [&_[role=menuitem]]:outline-none [&_[role=menuitem]:focus]:bg-accent [&_[role=separator]]:my-1 [&_[role=separator]]:h-px [&_[role=separator]]:bg-border [&_span]:flex [&_span]:items-center [&_span]:gap-2 [&_svg]:size-4 [&_kbd]:text-xs [&_kbd]:text-muted-foreground';

type Props = {
  directory: string;
  view: ReturnType<typeof useFileList>;
  actions: FileActions;
  loading: boolean;
  reading: string;
  cutPaths: Set<string>;
  pendingPaths: Set<string>;
};
export function FileTable({
  directory,
  view,
  actions,
  loading,
  reading,
  cutPaths,
  pendingPaths,
}: Props) {
  const { t } = useI18n();
  const {
    visible,
    selectedEntries,
    selection,
    select,
    selectPage,
    checked,
    sort,
    changeSort,
    start,
    total,
    previous,
    next,
  } = view;
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loading && view.reveal) {
      const target = top.current?.querySelector<HTMLButtonElement>(
        'tr[aria-selected="true"] button[data-file-name]',
      );
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    }
  }, [loading, view.reveal, start]);
  function changePage(go?: () => void) {
    if (!go) return;
    go();
    top.current?.scrollIntoView({ block: 'start' });
  }
  return (
    <div ref={top} aria-busy={loading} className="relative min-w-0 scroll-mt-14">
      {loading && !!visible.length && (
        <div className="absolute inset-0 z-10 bg-background/60 pt-8">
          <Spinner className="sticky top-16 mx-auto size-5" />
        </div>
      )}
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild disabled={loading}>
          <div inert={loading || undefined} className="min-h-48">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-9 pr-1">
                    <NativeInput
                      type="checkbox"
                      className="cursor-pointer accent-primary"
                      aria-label={t('fs.selectPage')}
                      title={t('fs.selectPage')}
                      ref={(el) => {
                        if (el) el.indeterminate = checked > 0 && checked < visible.length;
                      }}
                      disabled={!visible.length}
                      checked={visible.length > 0 && checked === visible.length}
                      onChange={(e) => selectPage(e.target.checked)}
                    />
                  </TableHead>
                  {columns.map(([key, label]) => {
                    const active = key === sort.key;
                    const Icon = active ? (sort.descending ? ArrowDown : ArrowUp) : ArrowsDownUp;
                    return (
                      <TableHead
                        key={key}
                        aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
                        className={cn(
                          key === 'modified' && 'hidden lg:table-cell',
                          key === 'mode' && 'hidden sm:table-cell',
                          key === 'name' && 'w-[45%]',
                        )}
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
                          <Icon className={cn('size-3.5', active && 'text-primary')} />
                        </button>
                      </TableHead>
                    );
                  })}
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!visible.length && (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="py-12 text-center text-sm text-muted-foreground"
                    >
                      {loading ? <Spinner className="mx-auto size-5" /> : t('common.empty')}
                    </TableCell>
                  </TableRow>
                )}
                {visible.map((row) => {
                  const checked = selection.has(row.path);
                  const items = checked
                    ? selectedEntries.filter((i) => !pendingPaths.has(i.path))
                    : [row];
                  const { path, name } = row;
                  return (
                    <ContextMenu.Root key={path} modal={false}>
                      <ContextMenu.Trigger asChild>
                        <TableRow
                          inert={pendingPaths.has(path) || undefined}
                          aria-busy={pendingPaths.has(path) || undefined}
                          aria-selected={checked}
                          data-state={checked ? 'selected' : undefined}
                          className="cursor-default aria-busy:opacity-60 [&>td]:py-2 data-[state=selected]:bg-primary/[0.07]"
                          onContextMenu={(event) => {
                            event.stopPropagation();
                            if (!checked) select(path);
                          }}
                          onClick={(e) => {
                            if ((e.target as Element).closest('button,input,a,[role=menuitem]'))
                              return;
                            select(path, e.shiftKey, e.ctrlKey || e.metaKey);
                          }}
                        >
                          <TableCell className="pr-1">
                            <NativeInput
                              type="checkbox"
                              checked={checked}
                              className="cursor-pointer accent-primary"
                              aria-label={name}
                              onChange={(event) =>
                                select(path, (event.nativeEvent as MouseEvent).shiftKey, true)
                              }
                            />
                          </TableCell>
                          <TableCell className="max-w-0">
                            <button
                              type="button"
                              data-file-name
                              title={path}
                              onAuxClick={(event) => {
                                if (row.is_dir && event.button === 1) {
                                  event.preventDefault();
                                  actions.openTab(path);
                                }
                              }}
                              className={cn(
                                'flex w-fit max-w-full cursor-pointer items-center gap-2 font-medium hover:text-primary [&>svg]:shrink-0',
                                cutPaths.has(path) &&
                                  'text-muted-foreground line-through decoration-dotted',
                              )}
                              onClick={(e) => {
                                if (e.shiftKey || e.ctrlKey || e.metaKey)
                                  select(path, e.shiftKey, e.ctrlKey || e.metaKey);
                                else actions.open(row);
                              }}
                            >
                              {reading === path ? <Spinner className="size-4" /> : entryIcon(row)}
                              <span className="truncate">{name}</span>
                            </button>
                            <span className="mt-1 block truncate text-xs text-muted-foreground lg:hidden">
                              {formatTimestamp(row.modified)}
                            </span>
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-sm tabular-nums">
                            {row.is_dir ? (
                              <DirectorySize
                                key={JSON.stringify([view.sizeEpoch, row.revision, row.modified])}
                                path={path}
                                size={view.sizes.get(path)}
                                onMeasured={(size) => view.measure(row, size)}
                                onDetails={() => actions.details(row)}
                              />
                            ) : (
                              <button
                                type="button"
                                title={t('fs.properties')}
                                className="cursor-pointer hover:text-primary hover:underline"
                                onClick={() => actions.details(row)}
                              >
                                {formatBytes(row.size)}
                              </button>
                            )}
                          </TableCell>
                          <TableCell className="hidden font-mono text-xs text-muted-foreground sm:table-cell">
                            {actions.permissions ? (
                              <button
                                type="button"
                                title={t('fs.chmod')}
                                onClick={() => actions.permissions?.([row])}
                                className="cursor-pointer rounded border bg-muted/40 px-1.5 py-0.5 hover:text-primary"
                              >
                                {row.mode || '—'}
                              </button>
                            ) : (
                              row.mode || '—'
                            )}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground tabular-nums lg:table-cell">
                            {formatTimestamp(row.modified)}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              {fileKind(row) === 'text' && (
                                <Button
                                  className="hidden sm:inline-flex"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={t(
                                    preferReader(row) ? 'fs.textPreview' : 'common.edit',
                                  )}
                                  title={t(preferReader(row) ? 'fs.textPreview' : 'common.edit')}
                                  onClick={() => actions.open(row)}
                                >
                                  {preferReader(row) ? <Eye /> : <PencilSimple />}
                                </Button>
                              )}
                              {row.is_dir ? (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title={t('fs.compress')}
                                  aria-label={t('fs.compress')}
                                  onClick={() => actions.compress([row])}
                                >
                                  <FileArchive />
                                </Button>
                              ) : (
                                <DownloadButton variant="ghost" size="icon-sm" source={row} />
                              )}
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t('fs.moreActions')}
                                    title={t('fs.moreActions')}
                                  >
                                    <DotsThree weight="bold" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className={menuStyle}>
                                  <FileMenu items={items} actions={actions} />
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </TableCell>
                        </TableRow>
                      </ContextMenu.Trigger>
                      <ContextMenu.Portal>
                        <ContextMenu.Content
                          onCloseAutoFocus={(e) => e.preventDefault()}
                          className={cn(
                            menuStyle,
                            'z-50 max-h-(--radix-context-menu-content-available-height) overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95',
                          )}
                        >
                          <FileMenu context items={items} actions={actions} />
                        </ContextMenu.Content>
                      </ContextMenu.Portal>
                    </ContextMenu.Root>
                  );
                })}
              </TableBody>
            </Table>
            <div
              className={cn(
                'flex flex-wrap items-center gap-2 border-t px-4 py-2 text-xs text-muted-foreground tabular-nums rounded-b-[12px] bg-card',
                (previous || next) && 'sticky bottom-0 z-[1]',
              )}
            >
              <span aria-live="polite">
                {t('fs.range', {
                  first: total ? start + 1 : 0,
                  last: start + visible.length,
                  total,
                })}
              </span>
              {directory && (
                <CurrentDirectorySize
                  key={JSON.stringify([view.sizeEpoch, directory])}
                  path={directory}
                />
              )}
              {!!selectedEntries.length && (previous || next) && (
                <span className="text-foreground">
                  {t('fsx.batchSelected', { count: selectedEntries.length })}
                </span>
              )}
              {(previous || next) && (
                <div className="ml-auto flex gap-1">
                  <Button
                    size="icon-xs"
                    aria-label={t('common.previousPage')}
                    title={t('common.previousPage')}
                    disabled={!previous}
                    variant="outline"
                    onClick={() => changePage(previous)}
                  >
                    <CaretLeft />
                  </Button>
                  <Button
                    size="icon-xs"
                    aria-label={t('common.nextPage')}
                    title={t('common.nextPage')}
                    disabled={!next}
                    variant="outline"
                    onClick={() => changePage(next)}
                  >
                    <CaretRight />
                  </Button>
                </div>
              )}
            </div>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content
            className={cn(
              menuStyle,
              'z-50 max-h-(--radix-context-menu-content-available-height) overflow-auto rounded-md border border-border-strong bg-popover p-1 text-popover-foreground shadow-lg',
            )}
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            <ContextMenu.Item onSelect={actions.create}>
              <span>
                <FilePlus />
                {t('fs.create')}
              </span>
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={actions.mkdir}>
              <span>
                <FolderPlus />
                {t('fs.mkdir')}
              </span>
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={actions.upload}>
              <span>
                <UploadSimple />
                {t('fs.upload')}
              </span>
            </ContextMenu.Item>
            {actions.paste && (
              <ContextMenu.Item onSelect={actions.paste}>
                <span>
                  <ClipboardText />
                  {t('fs.paste')}
                </span>
              </ContextMenu.Item>
            )}
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={actions.terminal}>
              <span>
                <TerminalWindow />
                {t('term.openHere')}
              </span>
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={actions.refresh}>
              <span>
                <ArrowsClockwise />
                {t('common.refresh')}
              </span>
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </div>
  );
}
