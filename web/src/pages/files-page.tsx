import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { showBatchFailures } from '@/components/batch-failures';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowsOutCardinal,
  CaretRight,
  ChartPieSlice,
  CloudArrowDown,
  Copy,
  DotsThree,
  DownloadSimple,
  FileArchive,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  LockKey,
  MagnifyingGlass,
  PencilSimple,
  PushPin,
  Trash as Trash2,
  UploadSimple,
  X,
} from '@phosphor-icons/react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import {
  ChmodDialog,
  CompressDialog,
  NameActionDialog,
  RecoveryBinDialog,
  TransferDialog,
  type ChmodModalState,
  type CompressModalState,
  type TransferModalState,
} from '@/components/files/file-action-dialogs';
import {
  BatchTransferDialog,
  DirSizeDialog,
  FileSearchDialog,
  OwnershipDialog,
  RemoteFetchDialog,
} from '@/components/files/file-advanced-dialogs';
import { CopyButton } from '@/components/copy-button';
import { DirectorySize } from '@/components/files/directory-size';
import {
  buildBreadcrumbs,
  isArchiveName,
  type EditingFile,
  type FileEntry,
  type FileListResponse,
  type FileVersion,
  type NameAction,
  type TransferAction,
} from '@/components/files/types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ConfirmOptions } from '@/contexts/confirm-context';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

const FileEditorDialog = lazy(() =>
  import('@/components/files/file-editor-dialog').then((m) => ({ default: m.FileEditorDialog })),
);
const HIDDEN_KEY = 'armilore_files_show_hidden';
export function FilesPage() {
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const initialQueryPath = searchParams.get('path') || '';
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [addressMode, setAddressMode] = useState(false);
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === '1');
  const [path, setPath] = useState('');
  const [parent, setParent] = useState('');
  const [supportsChmod, setSupportsChmod] = useState(false);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [editing, setEditing] = useState<EditingFile | null>(null);
  const [directory, setDirectory] = useState('');
  const [versions, setVersions] = useState<FileVersion[] | null>(null);
  const [filter, setFilter] = useState('');

  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [mode, setMode] = useState<NameAction>('mkdir');
  const [original, setOriginal] = useState('');
  const [newDirOpen, setNewDirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');

  const [transferModal, setTransferModal] = useState<TransferModalState | null>(null);
  const [compressModal, setCompressModal] = useState<CompressModalState | null>(null);
  const [chmodModal, setChmodModal] = useState<ChmodModalState | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<{ id: number; label: string; path: string }[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [fetchOpen, setFetchOpen] = useState(false);
  const [sizeEntry, setSizeEntry] = useState<FileEntry | null>(null);
  const [ownerEntry, setOwnerEntry] = useState<FileEntry | null>(null);
  const [batchAction, setBatchAction] = useState<'copy' | 'move' | null>(null);

  const filtered = entries.filter(
    (row) =>
      (showHidden || !row.name.startsWith('.')) &&
      row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const breadcrumbs = useMemo(() => buildBreadcrumbs(directory), [directory]);

  const load = useCallback((targetPath: string, fallbackToRoot = false) => {
    return api
      .get<FileListResponse>(`/files?path=${encodeURIComponent(targetPath)}`)
      .then((res) => {
        setPath(res.path);
        setDirectory(res.path);
        setFilter('');
        setParent(res.parent);
        setSupportsChmod(Boolean(res.supports_chmod));
        setEntries(res.entries || []);
        setSelected([]);
      })
      .catch(async (err: unknown) => {
        if (fallbackToRoot && targetPath) {
          try {
            const fallback = await api.get<FileListResponse>('/files?path=');
            setPath(fallback.path);
            setDirectory(fallback.path);
            setFilter('');
            setParent(fallback.parent);
            setSupportsChmod(Boolean(fallback.supports_chmod));
            setEntries(fallback.entries || []);
            return;
          } catch {
            // fall through to original error toast
          }
        }
        toast.error(errorMessage(err));
      });
  }, []);

  const loadFavorites = useCallback(() => {
    void api
      .get<{ id: number; label: string; path: string }[]>('/files/favorites', true)
      .then((list) => setFavorites(list || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void load(initialQueryPath, Boolean(initialQueryPath));
    loadFavorites();
  }, [load, loadFavorites, initialQueryPath]);

  async function toggleFavorite() {
    if (!directory) return;
    const existing = favorites.find((f) => f.path === directory);
    try {
      if (existing) {
        await api.delete(`/files/favorites/${existing.id}`);
      } else {
        await api.post('/files/favorites', { path: directory });
      }
      loadFavorites();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function runBatchDelete() {
    if (selected.length === 0) return;
    try {
      const res = await api.post<{
        processed: number;
        failed: number;
        failures?: { path: string; error: string }[];
      }>('/files/batch', { action: 'delete', paths: selected });
      if (res.failed > 0) {
        showBatchFailures(t, res.processed, res.failed, res.failures || []);
      } else {
        toast.success(t('common.success'));
      }
      setSelected([]);
      await load(directory);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function openDialog(action: NameAction, row?: FileEntry) {
    setOriginal(row?.path || '');
    setNewDirName(row?.name || '');
    setMode(action);
    setNewDirOpen(true);
  }

  function openTransfer(action: TransferAction, row: FileEntry) {
    const sep = directory.includes('\\') ? '\\' : '/';
    const base = directory.replace(/[\\/]+$/, '');
    const suggested =
      action === 'copy' ? `${base}${sep}${row.name}.copy` : `${base}${sep}${row.name}`;
    setTransferModal({ action, source: row, target: suggested });
  }

  function openCompress(row: FileEntry) {
    setCompressModal({ source: row, format: 'tar.gz', archiveName: `${row.name}.tar.gz` });
  }

  function openChmod(row: FileEntry) {
    const raw = row.mode && row.mode !== '—' ? row.mode : row.is_dir ? '0755' : '0644';
    setChmodModal({ entry: row, octal: raw });
  }

  async function listVersions() {
    try {
      setVersions(await api.get<FileVersion[]>('/files/recovery'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function mutate(action: 'delete' | 'restore', target: string) {
    try {
      await api.post('/files/edit', { action, path: target, confirm: true });
      if (action === 'restore') await listVersions();
      await load(directory);
      toast.success(t('common.success'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function uploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (files.length === 0 || !directory) return;
    setUploading(true);
    try {
      for (const file of files) {
        const qs = new URLSearchParams({ dir: directory, name: file.name, overwrite: 'true' });
        const resp = await fetch(apiUrl(`/files/upload?${qs.toString()}`), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        });
        const payload = (await resp.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (!resp.ok || payload?.ok === false) {
          throw new Error(payload?.error || `HTTP ${resp.status}`);
        }
        toast.success(t('fs.uploadSuccess', { name: file.name }));
      }
      await load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  }

  function deleteConfirm(entry: FileEntry): ConfirmOptions {
    return {
      title: t('fs.deleteTitle', { name: entry.name }),
      description: t('fs.deleteDesc'),
      confirmText: t('fs.delete'),
      destructive: true,
    };
  }

  async function openEntry(entry: FileEntry) {
    if (entry.is_dir) {
      void load(entry.path);
      return;
    }
    try {
      const res = await api.get<EditingFile>(`/files/read?path=${encodeURIComponent(entry.path)}`);
      setEditing(res);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function submitNameAction() {
    const value = newDirName.trim();
    if (!value) return;
    if (/[\\/]/.test(value) || value === '.' || value === '..') {
      toast.error(t('fs.invalid'));
      return;
    }
    const sep = directory.includes('\\') ? '\\' : '/';
    const full = directory.replace(/[\\/]+$/, '') + sep + value;
    try {
      await api.post(
        '/files/edit',
        mode === 'rename'
          ? { action: mode, path: original, target: full }
          : { action: mode, path: full },
      );
      setNewDirOpen(false);
      setNewDirName('');
      await load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function submitTransfer() {
    if (!transferModal || !transferModal.target.trim()) return;
    try {
      await api.post('/files/edit', {
        action: transferModal.action,
        path: transferModal.source.path,
        target: transferModal.target.trim(),
      });
      toast.success(t('common.success'));
      setTransferModal(null);
      await load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function submitCompress() {
    if (!compressModal || !compressModal.archiveName.trim()) return;
    const name = compressModal.archiveName.trim();
    if (/[\\/]/.test(name) || name === '.' || name === '..') {
      toast.error(t('fs.invalid'));
      return;
    }
    const sep = directory.includes('\\') ? '\\' : '/';
    const target = directory.replace(/[\\/]+$/, '') + sep + name;
    try {
      await api.post('/files/edit', {
        action: 'compress',
        path: compressModal.source.path,
        format: compressModal.format,
        target,
      });
      toast.success(t('common.success'));
      setCompressModal(null);
      await load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleExtract(entry: FileEntry) {
    try {
      await api.post('/files/edit', { action: 'extract', path: entry.path, target: directory });
      toast.success(t('common.success'));
      await load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function submitChmod() {
    if (!chmodModal) return;
    try {
      await api.post('/files/edit', {
        action: 'chmod',
        path: chmodModal.entry.path,
        mode: chmodModal.octal.trim(),
      });
      toast.success(t('common.success'));
      setChmodModal(null);
      await load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-grid">
      <Card
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files?.length) void uploadFiles(e.dataTransfer.files);
        }}
        className={cn(dragOver && 'ring-2 ring-primary/50')}
      >
        <CardHeader className="flex-col items-stretch gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-[160px] flex-1 items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                disabled={!parent}
                onClick={() => parent && void load(parent)}
              >
                <ArrowUp weight="regular" />
              </Button>
              {addressMode ? (
                <Input
                  aria-label={t('fs.address')}
                  autoFocus
                  value={path}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={() => setAddressMode(false)}
                  onChange={(e) => setPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setAddressMode(false);
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      setAddressMode(false);
                      void load(path);
                    }
                  }}
                  className="min-w-0 flex-1 font-mono text-xs"
                />
              ) : (
                <div className="flex h-9 min-w-0 flex-1 items-center overflow-hidden rounded-md border bg-background px-1 text-xs">
                  <div
                    className="flex max-w-[calc(100%-24px)] items-center overflow-x-auto font-mono [scrollbar-width:none]"
                    ref={(el) => {
                      if (el) el.scrollLeft = el.scrollWidth;
                    }}
                  >
                    {breadcrumbs.map((crumb, idx) => (
                      <span key={crumb.path} className="flex shrink-0 items-center">
                        {!!idx && <CaretRight className="size-3 text-muted-foreground" />}
                        <button
                          className="cursor-pointer rounded px-2 py-1 whitespace-nowrap hover:bg-muted"
                          title={crumb.path}
                          onClick={() => {
                            if (idx === breadcrumbs.length - 1) {
                              setPath(directory);
                              setAddressMode(true);
                            } else void load(crumb.path);
                          }}
                        >
                          {crumb.label}
                        </button>
                      </span>
                    ))}
                  </div>
                  <button
                    aria-label={t('fs.address')}
                    title={t('fs.address')}
                    className="h-full min-w-6 flex-1 cursor-text"
                    onClick={() => {
                      setPath(directory);
                      setAddressMode(true);
                    }}
                  />
                </div>
              )}
              <CopyButton text={directory} variant="outline" />
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs">
              <input
                type="checkbox"
                className="accent-primary"
                checked={showHidden}
                onChange={(e) => {
                  setShowHidden(e.target.checked);
                  localStorage.setItem(HIDDEN_KEY, e.target.checked ? '1' : '0');
                  setSelected([]);
                }}
              />
              {t('fs.hidden')}
            </label>
            <Input
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setSelected([]);
              }}
              placeholder={t('common.name')}
              className="w-[150px]"
            />
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void uploadFiles(e.target.files);
              }}
            />
            <Button
              size="sm"
              disabled={!directory || uploading}
              onClick={() => uploadInputRef.current?.click()}
            >
              {uploading ? <Spinner className="size-3.5" /> : <UploadSimple className="size-4" />}
              {uploading ? t('fs.uploading') : t('fs.upload')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!directory}
              onClick={() => openDialog('create')}
            >
              <FilePlus className="size-4" />
              {t('fs.create')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!directory}
              onClick={() => openDialog('mkdir')}
            >
              <FolderPlus className="size-4" />
              {t('fs.mkdir')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!directory}
              onClick={() => setSearchOpen(true)}
            >
              <MagnifyingGlass className="size-4" />
              {t('fsx.search')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!directory}
              onClick={() => setFetchOpen(true)}
            >
              <CloudArrowDown className="size-4" />
              {t('fsx.remoteFetch')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!directory}
              onClick={() => void toggleFavorite()}
            >
              <PushPin className="size-4" />
              {favorites.some((f) => f.path === directory)
                ? t('fsx.unpinFavorite')
                : t('fsx.pinFavorite')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void listVersions()}>
              {t('fs.bin')}
            </Button>
          </div>

          {favorites.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-2xs font-medium text-muted-foreground">
                {t('fsx.favorites')}:
              </span>
              {favorites.map((fav) => (
                <span
                  key={fav.id}
                  className="inline-flex items-center gap-1 rounded-md border bg-muted/35 px-2 py-0.5"
                >
                  <button
                    type="button"
                    className="cursor-pointer font-mono hover:text-primary"
                    onClick={() => void load(fav.path)}
                  >
                    {fav.label}
                  </button>
                  <button
                    type="button"
                    className="cursor-pointer text-muted-foreground hover:text-destructive"
                    onClick={async () => {
                      await api.delete(`/files/favorites/${fav.id}`);
                      loadFavorites();
                    }}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {selected.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
              <span className="font-medium">
                {t('fsx.batchSelected', { count: selected.length })}
              </span>
              <Button size="xs" variant="outline" onClick={() => setBatchAction('copy')}>
                {t('fsx.batchCopy')}
              </Button>
              <Button size="xs" variant="outline" onClick={() => setBatchAction('move')}>
                {t('fsx.batchMove')}
              </Button>
              <AsyncButton
                size="xs"
                variant="outline"
                className="text-destructive"
                onClick={runBatchDelete}
              >
                {t('fsx.batchDelete')}
              </AsyncButton>
              <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setSelected([])}>
                {t('common.cancel')}
              </Button>
            </div>
          )}

          {dragOver && <span className="font-medium text-primary">{t('fs.uploadDropHint')}</span>}
        </CardHeader>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={filtered.length > 0 && selected.length === filtered.length}
                    onChange={(e) =>
                      setSelected(e.target.checked ? filtered.map((r) => r.path) : [])
                    }
                  />
                </TableHead>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('fs.size')}</TableHead>
                <TableHead>{t('fs.mode')}</TableHead>
                <TableHead>{t('fs.modified')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((entry) => (
                  <TableRow key={entry.path}>
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={entry.name}
                        checked={selected.includes(entry.path)}
                        onChange={(e) =>
                          setSelected((prev) =>
                            e.target.checked
                              ? [...prev, entry.path]
                              : prev.filter((p) => p !== entry.path),
                          )
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => void openEntry(entry)}
                        className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground hover:text-primary"
                      >
                        {entry.is_dir ? (
                          <Folder className="size-4 text-primary" />
                        ) : isArchiveName(entry.name) ? (
                          <FileArchive className="size-4 text-amber-600 dark:text-amber-400" />
                        ) : (
                          <FileText className="size-4 text-muted-foreground" />
                        )}
                        <span>{entry.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">
                      {entry.is_dir ? (
                        <DirectorySize entry={entry} onDetails={() => setSizeEntry(entry)} />
                      ) : (
                        formatBytes(entry.size)
                      )}
                    </TableCell>
                    <TableCell>
                      {supportsChmod ? (
                        <button
                          type="button"
                          onClick={() => openChmod(entry)}
                          className="cursor-pointer rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                        >
                          {entry.mode || '—'}
                        </button>
                      ) : (
                        <span className="font-mono text-xs text-muted-foreground">
                          {entry.mode || '—'}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {formatTimestamp(entry.modified)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        {!entry.is_dir && !isArchiveName(entry.name) && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('common.edit')}
                            title={t('common.edit')}
                            onClick={() => void openEntry(entry)}
                          >
                            <PencilSimple className="size-4" />
                          </Button>
                        )}
                        {!entry.is_dir && (
                          <Button
                            asChild
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('fs.download')}
                            title={t('fs.download')}
                          >
                            <a
                              href={apiUrl(
                                `/files/download?path=${encodeURIComponent(entry.path)}`,
                              )}
                            >
                              <DownloadSimple className="size-4" />
                            </a>
                          </Button>
                        )}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t('fs.moreActions')}
                              title={t('fs.moreActions')}
                            >
                              <DotsThree weight="bold" className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => openDialog('rename', entry)}>
                              <PencilSimple className="size-4" />
                              {t('fs.rename')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => openTransfer('copy', entry)}>
                              <Copy className="size-4" />
                              {t('fs.copyTo')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => openTransfer('move', entry)}>
                              <ArrowsOutCardinal className="size-4" />
                              {t('fs.moveTo')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => openCompress(entry)}>
                              <FileArchive className="size-4" />
                              {t('fs.compress')}
                            </DropdownMenuItem>
                            {!entry.is_dir && isArchiveName(entry.name) && (
                              <DropdownMenuItem onSelect={() => void handleExtract(entry)}>
                                <FileArchive className="size-4 text-primary" />
                                {t('fs.extract')}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onSelect={() => openChmod(entry)}>
                              <LockKey className="size-4" />
                              {t('fs.chmod')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setOwnerEntry(entry)}>
                              <LockKey className="size-4" />
                              {t('fsx.recursivePerms')}
                            </DropdownMenuItem>
                            {entry.is_dir && (
                              <DropdownMenuItem onSelect={() => setSizeEntry(entry)}>
                                <ChartPieSlice className="size-4" />
                                {t('fsx.dirSize')}
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        <AsyncButton
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('fs.delete')}
                          title={t('fs.delete')}
                          confirm={deleteConfirm(entry)}
                          onClick={() => mutate('delete', entry.path)}
                        >
                          <Trash2 className="text-destructive" />
                        </AsyncButton>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <RecoveryBinDialog
        versions={versions}
        onClose={() => setVersions(null)}
        onRestore={(id) => mutate('restore', id)}
      />

      {editing && (
        <Suspense
          fallback={
            <Dialog open>
              <DialogContent>
                <DialogTitle>{t('common.loading')}</DialogTitle>
              </DialogContent>
            </Dialog>
          }
        >
          <FileEditorDialog
            editing={editing}
            onClose={() => setEditing(null)}
            onSaved={() => void load(directory)}
          />
        </Suspense>
      )}

      <NameActionDialog
        open={newDirOpen}
        mode={mode}
        value={newDirName}
        onChange={setNewDirName}
        onClose={() => setNewDirOpen(false)}
        onSubmit={submitNameAction}
      />

      <TransferDialog
        modal={transferModal}
        onChange={setTransferModal}
        onClose={() => setTransferModal(null)}
        onSubmit={submitTransfer}
      />

      <CompressDialog
        modal={compressModal}
        onChange={setCompressModal}
        onClose={() => setCompressModal(null)}
        onSubmit={submitCompress}
      />

      <ChmodDialog
        modal={chmodModal}
        onChange={setChmodModal}
        onClose={() => setChmodModal(null)}
        onSubmit={submitChmod}
      />

      <FileSearchDialog
        key={directory + String(showHidden)}
        showHidden={showHidden}
        open={searchOpen}
        dir={directory}
        onClose={() => setSearchOpen(false)}
        onNavigate={(dir) => void load(dir)}
      />

      <RemoteFetchDialog
        open={fetchOpen}
        dir={directory}
        onClose={() => setFetchOpen(false)}
        onDone={() => load(directory)}
      />

      <DirSizeDialog entry={sizeEntry} onClose={() => setSizeEntry(null)} />

      <OwnershipDialog
        entry={ownerEntry}
        onClose={() => setOwnerEntry(null)}
        onDone={() => load(directory)}
      />

      <BatchTransferDialog
        action={batchAction}
        paths={selected}
        defaultDir={directory}
        onClose={() => setBatchAction(null)}
        onDone={async () => {
          setSelected([]);
          await load(directory);
        }}
      />
    </div>
  );
}
