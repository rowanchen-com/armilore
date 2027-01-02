import { FileToolbar } from '@/components/files/file-toolbar';
import { FileSelectionBar } from '@/components/files/file-selection-bar';
import { FileViewerDialogs } from '@/components/files/file-viewer-dialogs';
import type { SubmittedTask } from '@/lib/tasks/status';
import { fileTransferReport } from '@/lib/files/transfer';
import { FileTable } from '@/components/files/file-table';
import { useFileShortcuts } from '@/components/files/use-file-shortcuts';
import { TransferDialog } from '@/components/files/transfer-dialog';
import type { FileTransfer } from '@/components/files/use-transfer-plan';
import { useDirectoryFavorites } from '@/components/files/use-directory-favorites';
import { DirectoryTabBar } from '@/components/files/directory-tab-bar';
import { relocatedPath, type PathChange } from '@/components/files/directory-tabs';
import { DialogPresence } from '@/components/ui/dialog';
import { showBatchFailures } from '@/components/common/batch-failures';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useFileBrowser } from '@/components/files/use-file-browser';
import { PendingUploads } from '@/components/files/pending-uploads';
import { UploadSettingsDialog } from '@/components/files/upload-settings-dialog';
import { UploadStatus } from '@/components/files/upload-status';
import { useFileUpload } from '@/components/files/use-file-upload';
import { toast } from 'sonner';
import { useRecycleSetting } from '@/hooks/use-recycle-setting';
import { FileSharesDialog } from '@/components/files/file-shares-dialog';
import { DeleteFilesDialog } from '@/components/files/delete-files-dialog';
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
import { useI18n } from '@/hooks/use-i18n';
import { copyText } from '@/lib/clipboard';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

export function FilesPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const browser = useFileBrowser();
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
    showHidden,
    toggleHidden,
    load,
    refresh,
    refreshSelected,
    refreshBackground,
    openEntry,
    cancelRead,
    editing,
    setPreview,
  } = browser;
  const queue = useFileUpload(directory, uploadChunkBytes, refreshBackground);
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
  const loadFavorites = favorites.refresh;
  const [searchOpen, setSearchOpen] = useState(false);
  const [fetchOpen, setFetchOpen] = useState(false);
  const [detailEntry, setDetailEntry] = useState<FileEntry | null>(null);
  const [permissionItems, setPermissionItems] = useState<FileEntry[] | null>(null);
  const [batch, setBatch] = useState<FileTransfer | null>(null);
  const [clipboard, setClipboard] = useState<FileTransfer | null>(null);
  const [deleting, setDeleting] = useState<string[]>([]);
  const [share, setShare] = useState<FileEntry | null>();
  const recycle = useRecycleSetting();
  const [deletion, setDeletion] = useState<FileEntry[]>();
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

  function remove(items: FileEntry[]) {
    if (!busy && items.length && !items.some((item) => pendingPaths.has(item.path)))
      setDeletion(items);
  }
  async function confirmRemoval(items: FileEntry[], permanent: boolean) {
    setDeleting((prev) => [...prev, ...items.map((i) => i.path)]);
    try {
      const res = await api.post<{
        processed: number;
        failed: number;
        failures?: { path: string; error: string }[];
      }>('/files/batch', {
        action: permanent ? 'purge' : 'delete',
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
            <FileToolbar
              recycle={recycle}
              browser={browser}
              queue={queue}
              favorites={favorites}
              addressButton={addressButton}
              onCreate={openDialog}
              onUploadSettings={() => setUploadSettings(true)}
              onFetch={() => setFetchOpen(true)}
              onSearch={() => setSearchOpen(true)}
              onShares={() => setShare(null)}
              onRecovery={() => setRecoveryOpen(true)}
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
            <FileSelectionBar
              clipboard={clipboard}
              selected={selected}
              busy={busy}
              onPaste={paste}
              onClearClipboard={() => setClipboard(null)}
              onPermissions={supportsChmod ? setPermissionItems : undefined}
              onCompress={openCompress}
              onMark={mark}
              onTransfer={(action) => setBatch({ action, items: selected, from: directory })}
              onRemove={remove}
              onClearSelection={listView.clear}
            />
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
                share: setShare,
                details: setDetailEntry,
              }}
            />
          </CardContent>
        </Card>
      )}

      <DialogPresence>
        {share !== undefined && (
          <FileSharesDialog entry={share} close={() => setShare(undefined)} />
        )}
      </DialogPresence>
      <DialogPresence>
        {deletion && (
          <DeleteFilesDialog
            items={deletion}
            recycle={recycle.enabled}
            close={() => setDeletion(undefined)}
            submit={(permanent) => confirmRemoval(deletion, permanent)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {recoveryOpen && (
          <RecoveryDialog onClose={() => setRecoveryOpen(false)} onRestore={refreshBackground} />
        )}
      </DialogPresence>

      <FileViewerDialogs
        browser={browser}
        onExtract={(task, dir) => fileJobs.submitted(task, 'files.extract', dir)}
      />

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
