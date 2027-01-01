import { ArchiveDialog } from '@/components/files/archive-dialog';
import type { SubmittedTask } from '@/lib/tasks/status';
import { fileTransferReport } from '@/lib/files/transfer';
import { fileKind } from '@/components/files/file-kind';
import { TextPreviewDialog } from '@/components/files/text-preview-dialog';
import { FilePreviewDialog } from '@/components/files/file-preview-dialog';
import { FileTable } from '@/components/files/file-table';
import { useFileShortcuts } from '@/components/files/use-file-shortcuts';
import { TransferDialog } from '@/components/files/transfer-dialog';
import type { FileTransfer } from '@/components/files/use-transfer-plan';
import { AddressBar } from '@/components/files/address-bar';
import { DirectoryFavorites } from '@/components/files/directory-favorites';
import { useDirectoryFavorites } from '@/components/files/use-directory-favorites';
import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { AddDirectoryTab, DirectoryTabBar } from '@/components/files/directory-tab-bar';
import { relocatedPath, type PathChange } from '@/components/files/directory-tabs';
import { DialogPresence, Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { showBatchFailures } from '@/components/common/batch-failures';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  ClipboardText,
  CaretDown,
  Scissors,
  Copy,
  CloudArrowDown,
  FileArchive,
  FilePlus,
  FolderPlus,
  LockKey,
  MagnifyingGlass,
  Plus,
  PushPin,
  TerminalWindow,
  UploadSimple,
  SlidersHorizontal,
  X,
  Trash,
} from '@phosphor-icons/react';
import { useFileBrowser } from '@/components/files/use-file-browser';
import { formatBytes } from '@/lib/format';
import { PendingUploads } from '@/components/files/pending-uploads';
import { UploadSettingsDialog } from '@/components/files/upload-settings-dialog';
import { UploadStatus } from '@/components/files/upload-status';
import { useFileUpload } from '@/components/files/use-file-upload';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { NameActionDialog } from '@/components/files/name-action-dialog';
import { RecoveryDialog } from '@/components/files/recovery-dialog';
import { PermissionDialog } from '@/components/files/permission-dialog';
import { FilePropertiesDialog } from '@/components/files/file-properties-dialog';
import { useFileJobs } from '@/components/files/use-file-jobs';
import { CompressDialog } from '@/components/files/compress-dialog';
import { RemoteFetchDialog } from '@/components/files/remote-fetch-dialog';
import { FileSearchDialog } from '@/components/files/search-dialog';
import type { FileEntry, NameAction, TransferAction } from '@/components/files/types';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ConfirmOptions } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { copyText } from '@/lib/clipboard';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

const loadEditor = () =>
  import('@/components/files/file-editor-dialog').then((m) => ({ default: m.FileEditorDialog }));
const FileEditorDialog = lazy(loadEditor);

export function FilesPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const {
    browserRoot,
    directory,
    tabs,
    pathsChanged,
    parent,
    supportsChmod,
    archiveFormats,
    uploadChunkBytes,
    pendingUploads,
    listView,
    loading,
    failure,
    previousDirectory,
    reading,
    back,
    forward,
    filter,
    setFilter,
    showHidden,
    toggleHidden,
    load,
    refresh,
    refreshSelected,
    refreshBackground,
    openEntry,
    editEntry,
    cancelRead,
    editing,
    preview,
    setPreview,
    closeEditor,
  } = useFileBrowser();
  // Fetch the editor chunk in parallel with the file contents.
  useEffect(() => {
    if (reading) void loadEditor().catch(() => undefined);
  }, [reading]);
  const queue = useFileUpload(directory, uploadChunkBytes, refreshBackground);
  const { uploadInputRef, uploadFiles } = queue;
  const [uploadSettings, setUploadSettings] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [mode, setMode] = useState<NameAction>('mkdir');
  const [original, setOriginal] = useState<FileEntry>();
  const [newDirOpen, setNewDirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');

  const [archive, setArchive] = useState<{ items: FileEntry[]; dir: string } | null>(null);
  const fileJobs = useFileJobs(directory, refreshBackground, transferQueued);
  const favorites = useDirectoryFavorites();
  const currentFavorite = favorites.items.find((item) => item.path === directory);
  const loadFavorites = favorites.refresh;
  const [searchOpen, setSearchOpen] = useState(false);
  const [fetchOpen, setFetchOpen] = useState(false);
  const [detailEntry, setDetailEntry] = useState<FileEntry | null>(null);
  const [permissionItems, setPermissionItems] = useState<FileEntry[] | null>(null);
  const [batch, setBatch] = useState<FileTransfer | null>(null);
  const [clipboard, setClipboard] = useState<FileTransfer | null>(null);
  const [deleting, setDeleting] = useState<string[]>([]);
  const confirm = useConfirm();
  const pendingPaths = new Set(deleting);
  const selected = listView.selectedEntries.filter((item) => !pendingPaths.has(item.path));
  const single = selected.length === 1 ? selected[0] : undefined;
  const addressButton = useRef<HTMLButtonElement>(null);
  const busy = loading;
  const cutPaths = new Set(
    clipboard?.action === 'move' ? clipboard.items.map((row) => row.path) : [],
  );

  function reconcilePaths(changes: PathChange[]) {
    if (!changes.length) return;
    pathsChanged(changes);
    setClipboard((current) => {
      if (!current) return null;
      const items = current.items.filter(
        (entry) => relocatedPath(entry.path, changes) === entry.path,
      );
      if (items.length === current.items.length) return current;
      return items.length ? { ...current, items } : null;
    });
  }

  async function remove(items: FileEntry[]) {
    if (busy || !items.length || items.some((item) => pendingPaths.has(item.path))) return;
    const options =
      items.length === 1
        ? deleteConfirm(items[0])
        : {
            title: t('fsx.batchDelete'),
            description:
              t('fsx.batchSelected', { count: items.length }) + ' · ' + t('fs.deleteDesc'),
            confirmText: t('fs.delete'),
            destructive: true,
          };
    if (!(await confirm(options))) return;
    setDeleting((prev) => [...prev, ...items.map((i) => i.path)]);
    try {
      const res = await api.post<{
        processed: number;
        failed: number;
        failures?: { path: string; error: string }[];
      }>('/files/batch', {
        action: 'delete',
        paths: items.map((row) => row.path),
        revisions: Object.fromEntries(items.map((row) => [row.path, row.revision])),
        confirm: true,
      });
      if (res.failed > 0) {
        showBatchFailures(t, res.processed, res.failed, res.failures || []);
      } else {
        toast.success(t('common.selectionDeleted'));
      }
      const removed = new Set(items.map((row) => row.path));
      for (const failed of res.failures ?? []) removed.delete(failed.path);
      reconcilePaths(Array.from(removed, (source) => ({ source })));
      refreshBackground();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setDeleting((prev) => prev.filter((path) => !items.some((item) => item.path === path)));
    }
  }

  function openDialog(action: NameAction, row?: FileEntry) {
    setOriginal(row);
    setNewDirName(row?.name || '');
    setMode(action);
    setNewDirOpen(true);
  }

  function openTransfer(action: TransferAction, row: FileEntry) {
    setBatch({ action, items: [row], from: directory });
  }

  function openCompress(items: FileEntry[]) {
    setArchive({ items, dir: directory });
  }

  function deleteConfirm(entry: FileEntry): ConfirmOptions {
    return {
      title: t('fs.deleteTitle', { name: entry.name }),
      description: t('fs.deleteDesc'),
      confirmText: t('fs.delete'),
      destructive: true,
    };
  }

  async function submitNameAction() {
    const value = newDirName.trim();
    const sep = directory.includes('\\') ? '\\' : '/';
    const full = directory.replace(/[\\/]+$/, '') + sep + value;
    try {
      await api.post(
        '/files/edit',
        mode === 'rename'
          ? { action: mode, path: original?.path, revision: original?.revision, target: full }
          : { action: mode, path: full },
      );
      setNewDirOpen(false);
      setNewDirName('');
      if (mode === 'rename' && original) {
        reconcilePaths([{ source: original.path, target: full }]);
        if (original.is_dir) loadFavorites();
      }
      await refreshSelected([full]);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  function mark(action: TransferAction, items: FileEntry[]) {
    setClipboard({ action, items, from: directory });
    listView.clear();
  }
  function transferQueued(task: SubmittedTask, transfer: FileTransfer, destination: string) {
    setBatch(null);
    const versions = new Map(transfer.items.map((item) => [item.path, item.revision]));
    const paste =
      transfer === clipboard ||
      (transfer.retryNames &&
        clipboard?.from === transfer.from &&
        clipboard.action === transfer.action);
    const selectedAtSubmission = transfer.retryNames ? selected : transfer.items;
    fileJobs.submitted(
      task,
      transfer.action === 'move' ? 'files.move' : 'files.copy',
      [destination, transfer.from],
      (output) => {
        const report = fileTransferReport(output);
        // Never queue an already-published target again if cleanup failed.
        const saved = new Set([...report.saved, ...report.published].map((row) => row.source));
        if (!saved.size) return;
        const completed = (item: FileEntry) =>
          saved.has(item.path) && versions.get(item.path) === item.revision;
        if (paste && clipboard) {
          const left = clipboard.items.filter((item) => !completed(item));
          setClipboard((current) =>
            current !== clipboard ? current : left.length ? { ...clipboard, items: left } : null,
          );
        } else {
          listView.deselect(selectedAtSubmission.filter(completed));
        }
        if (transfer.action === 'move' && report.saved.length) {
          reconcilePaths(report.saved);
          if (transfer.items.some((item) => item.is_dir && completed(item))) loadFavorites();
        }
      },
    );
  }
  function paste() {
    if (clipboard && !busy) setBatch(clipboard);
  }
  const up = parent ? () => void load(parent) : undefined;
  useFileShortcuts(
    !!directory && !busy,
    {
      'Alt+ArrowLeft': back,
      'Alt+ArrowRight': forward,
      'Alt+ArrowUp': up,
      'Alt+Enter': single && (() => setDetailEntry(single)),
      'Mod+Enter': single?.is_dir && (() => void tabs.open(single.path)),
      Backspace: up,
      F4: () => addressButton.current?.click(),
      'Alt+Shift+h': () => toggleHidden(!showHidden),
      'Alt+Shift+t': () =>
        navigate('/terminal?cwd=' + encodeURIComponent(single?.is_dir ? single.path : directory)),
      'Mod+Shift+c':
        !!selected.length &&
        (() =>
          void copyText(selected.map((item) => item.path).join('\n')).then((ok) =>
            ok ? toast.success(t('common.copied')) : toast.error(t('common.copyFailed')),
          )),
      'Mod+a': () => listView.selectPage(true),
      'Mod+Shift+f': () => setSearchOpen(true),
      'Mod+Shift+n': () => openDialog('mkdir'),
      'Mod+c': !!selected.length && (() => mark('copy', selected)),
      'Mod+x': !!selected.length && (() => mark('move', selected)),
      'Mod+v': !!clipboard && paste,
      Escape: selected.length ? listView.clear : !!clipboard && (() => setClipboard(null)),
      F2: single && (() => openDialog('rename', single)),
      Enter: single && (() => void openEntry(single)),
      Delete: !!selected.length && (() => void remove(selected)),
    },
    queue.uploadTransfer,
  );
  return (
    <div ref={browserRoot} className="space-y-grid">
      {failure ? (
        <>
          <Alert variant="destructive">
            <AlertDescription className="min-w-0 gap-3">
              <strong>{t('fs.openFailed')}</strong>
              {failure.path && (
                <p dir="auto" className="font-mono break-all">
                  {failure.path}
                </p>
              )}
              <p className="break-words">{failure.message}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={busy} onClick={() => void refresh()}>
                  {t(loading ? 'common.loading' : 'fs.queueRetry')}
                </Button>
                {previousDirectory && (
                  <Button
                    size="sm"
                    className="max-w-full"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void load(previousDirectory, 'initial')}
                  >
                    <span className="truncate">
                      {t('fs.back')} · {previousDirectory}
                    </span>
                  </Button>
                )}
                {failure.path && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void load('', 'initial')}
                  >
                    {t('fs.defaultDirectory')}
                  </Button>
                )}
              </div>
            </AlertDescription>
          </Alert>
          <UploadStatus />
        </>
      ) : (
        <Card
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy && !dragOver && e.dataTransfer.types.includes('Files')) setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (!busy && e.dataTransfer.files?.length) queue.uploadTransfer(e.dataTransfer);
          }}
          className={cn(dragOver && 'ring-2 ring-primary/50')}
        >
          {tabs.items.length > 1 && <DirectoryTabBar tabs={tabs} disabled={busy} />}
          <CardHeader className="@container flex-col flex-nowrap items-stretch gap-3">
            <div className="flex min-w-0 flex-col gap-2 @min-[76rem]:flex-row @min-[76rem]:items-center">
              <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <AddressBar
                    addressButton={addressButton}
                    key={tabs.active + ':' + directory}
                    directory={directory}
                    parent={parent}
                    load={load}
                    openTab={tabs.open}
                    back={back}
                    forward={forward}
                    refresh={refresh}
                    loading={busy}
                  />
                  <AsyncButton
                    variant="ghost"
                    size="icon-sm"
                    disabled={!directory || favorites.loading || !!favorites.loadError}
                    aria-label={t(currentFavorite ? 'fsx.unpinFavorite' : 'fsx.pinFavorite')}
                    title={t(currentFavorite ? 'fsx.unpinFavorite' : 'fsx.pinFavorite')}
                    className={cn(currentFavorite && 'text-primary')}
                    onClick={() =>
                      currentFavorite
                        ? favorites.remove(currentFavorite)
                        : favorites.save(directory)
                    }
                  >
                    <PushPin weight={currentFavorite ? 'fill' : 'regular'} className="size-4" />
                  </AsyncButton>
                  {tabs.items.length === 1 && (
                    <AddDirectoryTab tabs={tabs} disabled={busy || !directory} />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex shrink-0 cursor-pointer items-center gap-1.5 px-1 text-sm">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={showHidden}
                      onChange={(e) => toggleHidden(e.target.checked)}
                    />
                    {t('fs.hidden')}
                  </label>
                  <SearchField
                    label={t('fs.filter')}
                    value={filter}
                    onChange={setFilter}
                    className="min-w-0 flex-1 md:w-48 md:flex-none"
                  />
                </div>
              </div>
              <div
                className="flex min-w-0 items-center gap-2 overflow-x-auto py-0.5 [scrollbar-width:thin] [&>*]:shrink-0"
                inert={busy || undefined}
              >
                <input
                  ref={uploadInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void uploadFiles(e.target.files);
                  }}
                />
                <div className="inline-flex">
                  <Button
                    size="sm"
                    className="rounded-r-none"
                    disabled={!directory}
                    onClick={() => queue.choose(false)}
                  >
                    <UploadSimple className="size-4" />
                    {t('fs.upload')}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        disabled={!directory}
                        className="rounded-l-none border-l border-primary-foreground/25 px-2"
                        aria-label={t('fs.upload')}
                      >
                        <CaretDown weight="bold" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onSelect={() => queue.choose(false)}>
                        <UploadSimple />
                        {t('fs.upload')}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => queue.choose(true)}>
                        <FolderPlus />
                        {t('fs.uploadFolder')}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setUploadSettings(true)}>
                        <SlidersHorizontal />
                        {t('fs.uploadConcurrency')}
                      </DropdownMenuItem>
                      {!!uploadChunkBytes && (
                        <DropdownMenuLabel className="max-w-60 border-t mt-1 pt-2 text-xs font-normal whitespace-normal text-muted-foreground">
                          {t('fs.uploadChunkHint', {
                            size: formatBytes(uploadChunkBytes),
                          })}
                        </DropdownMenuLabel>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" disabled={!directory}>
                      <Plus weight="bold" className="size-3.5" />
                      {t('common.create')}
                      <CaretDown weight="bold" className="size-3 text-muted-foreground" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => openDialog('create')}>
                      <FilePlus />
                      {t('fs.create')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openDialog('mkdir')}>
                      <FolderPlus />
                      {t('fs.mkdir')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setFetchOpen(true)}>
                      <CloudArrowDown />
                      {t('fsx.remoteFetch')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!directory}
                  title="Ctrl / ⌘ + Shift + F"
                  onClick={() => setSearchOpen(true)}
                >
                  <MagnifyingGlass className="size-4" />
                  {t('fsx.search')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!directory}
                  onClick={() => navigate('/terminal?cwd=' + encodeURIComponent(directory))}
                >
                  <TerminalWindow className="size-4" />
                  {t('term.openHere')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="sm:ml-auto"
                  onClick={() => setRecoveryOpen(true)}
                >
                  <Trash className="size-4" />
                  {t('fs.bin')}
                </Button>
              </div>
            </div>
            <DirectoryFavorites
              favorites={favorites}
              disabled={busy}
              navigate={load}
              openTab={tabs.open}
            />

            <DialogPresence>
              {uploadSettings && <UploadSettingsDialog close={() => setUploadSettings(false)} />}
            </DialogPresence>
            <UploadStatus />
            {pendingUploads.length > 0 && (
              <PendingUploads
                dir={directory}
                items={pendingUploads}
                busy={busy}
                refresh={refresh}
                resume={queue.resumeFile}
              />
            )}
            {clipboard && (
              <div
                className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm motion-safe:animate-in motion-safe:fade-in-0"
                role="status"
              >
                {clipboard.action === 'copy' ? (
                  <Copy className="size-4" />
                ) : (
                  <Scissors className="size-4" />
                )}
                <span>
                  {t(clipboard.action === 'copy' ? 'fs.queuedCopy' : 'fs.queuedMove', {
                    count: clipboard.items.length,
                  })}
                </span>
                <span
                  className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                  title={clipboard.from}
                >
                  {clipboard.from}
                </span>
                <Button disabled={busy} size="xs" onClick={paste}>
                  <ClipboardText />
                  {t('fs.paste')}
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t('common.cancel')}
                  onClick={() => setClipboard(null)}
                >
                  <X />
                </Button>
              </div>
            )}
            {selected.length > 0 && (
              <div
                className="flex items-center gap-2 overflow-x-auto rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-sm [scrollbar-width:thin] [&>*]:shrink-0"
                inert={busy || undefined}
              >
                <span className="font-medium">
                  {t('fsx.batchSelected', { count: selected.length })}
                </span>
                {supportsChmod && (
                  <Button size="sm" variant="outline" onClick={() => setPermissionItems(selected)}>
                    <LockKey className="size-3.5" />
                    {t('fsx.recursivePerms')}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => openCompress(selected)}>
                  <FileArchive className="size-3.5" />
                  {t('fs.compress')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => mark('copy', selected)}>
                  <Copy className="size-3.5" />
                  {t('common.copy')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => mark('move', selected)}>
                  <Scissors className="size-3.5" />
                  {t('fs.cut')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setBatch({ action: 'copy', items: selected, from: directory })}
                >
                  {t('fs.copyTo')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setBatch({ action: 'move', items: selected, from: directory })}
                >
                  {t('fs.moveTo')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => void remove(selected)}
                >
                  <Trash className="size-3.5" />
                  {t('fs.delete')}
                </Button>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={listView.clear}>
                  {t('common.cancel')}
                </Button>
              </div>
            )}
            {dragOver && <span className="font-medium text-primary">{t('fs.uploadDropHint')}</span>}
          </CardHeader>

          <CardContent className="p-0">
            <FileTable
              directory={directory}
              view={listView}
              loading={busy}
              reading={reading}
              cutPaths={cutPaths}
              pendingPaths={pendingPaths}
              actions={{
                create: () => openDialog('create'),
                mkdir: () => openDialog('mkdir'),
                upload: () => queue.choose(false),
                terminal: () => navigate('/terminal?cwd=' + encodeURIComponent(directory)),
                refresh: () => void refresh(),
                open: openEntry,
                openTab: tabs.open,
                favorite:
                  favorites.loadError || favorites.loading
                    ? undefined
                    : (entry) => {
                        const existing = favorites.items.find((i) => i.path === entry.path);
                        return {
                          pinned: !!existing,
                          toggle: () =>
                            void (
                              existing ? favorites.remove(existing) : favorites.save(entry.path)
                            ).catch((err) => toast.error(errorMessage(err))),
                        };
                      },
                preview: (row) => {
                  cancelRead();
                  setPreview(row);
                },
                rename: (entry) => openDialog('rename', entry),
                remove,
                mark,
                paste: clipboard ? paste : undefined,
                transfer: openTransfer,
                compress: openCompress,
                extract: setPreview,
                permissions: supportsChmod ? setPermissionItems : undefined,
                details: setDetailEntry,
              }}
            />
          </CardContent>
        </Card>
      )}

      <DialogPresence>
        {recoveryOpen && (
          <RecoveryDialog onClose={() => setRecoveryOpen(false)} onRestore={refreshBackground} />
        )}
      </DialogPresence>

      <DialogPresence>
        {preview &&
          (fileKind(preview) === 'archive' ? (
            <ArchiveDialog
              key={preview.path}
              entry={preview}
              directory={directory}
              onClose={() => setPreview(null)}
              onQueued={(task, dir) => fileJobs.submitted(task, 'files.extract', dir)}
            />
          ) : fileKind(preview) === 'text' ? (
            <TextPreviewDialog
              key={preview.path}
              entry={preview}
              onClose={() => {
                cancelRead();
                setPreview(null);
              }}
              onEdit={(position) => void editEntry(preview, undefined, position)}
              reading={!!reading}
            />
          ) : (
            <FilePreviewDialog
              key={preview.path}
              entry={preview}
              visible={listView.visible}
              onSelect={setPreview}
              onClose={() => setPreview(null)}
            />
          ))}
      </DialogPresence>
      <DialogPresence>
        {editing && (
          <Suspense
            fallback={
              <Dialog open onOpenChange={(open) => !open && closeEditor()}>
                <DialogContent
                  aria-describedby={undefined}
                  className="h-[82dvh] max-w-[1160px] p-0"
                >
                  <DialogTitle className="h-[60px] truncate border-b pl-5 pr-14 text-sm leading-[60px]">
                    {editing.path}
                  </DialogTitle>
                  <p role="status" className="p-5 text-sm text-muted-foreground">
                    {t('common.loading')}
                  </p>
                </DialogContent>
              </Dialog>
            }
          >
            <FileEditorDialog
              editing={editing}
              onClose={closeEditor}
              onSaved={() => void refresh()}
            />
          </Suspense>
        )}
      </DialogPresence>

      <NameActionDialog
        open={newDirOpen}
        mode={mode}
        original={original}
        value={newDirName}
        onChange={setNewDirName}
        onClose={() => setNewDirOpen(false)}
        onSubmit={submitNameAction}
      />

      <DialogPresence>
        {archive && (
          <CompressDialog
            formats={archiveFormats}
            items={archive.items}
            dir={archive.dir}
            onClose={() => setArchive(null)}
            onQueued={(task) => {
              fileJobs.submitted(task, 'files.compress');
              setArchive(null);
            }}
          />
        )}
      </DialogPresence>
      {fileJobs.dialog}

      <FileSearchDialog
        key={directory + String(showHidden)}
        showHidden={showHidden}
        open={searchOpen && !editing}
        dir={directory}
        reading={reading}
        onClose={() => {
          cancelRead();
          setSearchOpen(false);
        }}
        onOpen={openEntry}
        onNavigate={(dir, path) => void load(dir, 'navigate', path ? [path] : [])}
      />

      <RemoteFetchDialog
        open={fetchOpen}
        dir={directory}
        onClose={() => setFetchOpen(false)}
        onQueued={(task, dir) => fileJobs.submitted(task, 'files.download', dir)}
      />

      <DialogPresence>
        {detailEntry && (
          <FilePropertiesDialog
            entry={detailEntry}
            key={detailEntry.path}
            cached={listView.sizes.get(detailEntry.path)}
            measure={listView.measure}
            onClose={() => setDetailEntry(null)}
          />
        )}
      </DialogPresence>

      <DialogPresence>
        {permissionItems && (
          <PermissionDialog
            items={permissionItems}
            onClose={() => setPermissionItems(null)}
            onDone={refreshSelected}
          />
        )}
      </DialogPresence>

      <DialogPresence>
        {batch && (
          <TransferDialog
            transfer={batch}
            directory={directory}
            onClose={() => setBatch(null)}
            onQueued={(task, destination) => transferQueued(task, batch, destination)}
          />
        )}
      </DialogPresence>
    </div>
  );
}
