import { useCallback, useEffect, useState } from 'react';
import { ArrowUp, FileText, Folder, FolderPlus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import type { ConfirmOptions } from '@/contexts/confirm-context';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';

interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number;
}

/** `/files/edit` actions that take a name from the name dialog. */
type NameAction = 'mkdir' | 'create' | 'rename';
/** `/files/edit` actions that ask for confirmation first. */
type ConfirmAction = 'delete' | 'restore';

const NAME_ACTION_LABELS: Record<NameAction, MessageKey> = {
  mkdir: 'fs.mkdir',
  create: 'fs.create',
  rename: 'fs.rename',
};

export function FilesPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [path, setPath] = useState('');
  const [parent, setParent] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  type Version = { id: string; path: string; time: number; history: boolean };
  const [editing, setEditing] = useState<{
    path: string;
    content: string;
    revision: string;
  } | null>(null);
  const [initial, setInitial] = useState('');
  const [directory, setDirectory] = useState('');
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [mode, setMode] = useState<NameAction>('mkdir');
  const [original, setOriginal] = useState('');
  const [filter, setFilter] = useState('');
  const filtered = entries.filter((row) =>
    row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  async function closeEditor() {
    if (editing && editing.content !== initial) {
      const discard = await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      });
      if (!discard) return;
    }
    setEditing(null);
  }
  function openDialog(action: NameAction, row?: FileEntry) {
    setOriginal(row?.path || '');
    setNewDirName(row?.name || '');
    setMode(action);
    setNewDirOpen(true);
  }
  async function listVersions() {
    try {
      setVersions(await api.get<Version[]>('/files/recovery'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  /** Runs after the button's confirm dialog (see `deleteConfirm` and `restoreConfirm`). */
  async function mutate(action: ConfirmAction, target: string) {
    try {
      await api.post('/files/edit', { action, path: target, confirm: true });
      if (action === 'restore') await listVersions();
      await load(directory);
      toast.success(t('common.success'));
    } catch (e) {
      toast.error(errorMessage(e));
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
  /** A history entry is saved as a copy next to the file; a deleted item goes back in place. */
  function restoreConfirm(row: Version): ConfirmOptions {
    return row.history
      ? {
          title: t('fs.copyTitle', { name: row.path }),
          description: t('fs.copyDesc'),
          confirmText: t('fs.copy'),
        }
      : {
          title: t('fs.restoreTitle', { name: row.path }),
          description: t('fs.restoreDesc'),
          confirmText: t('fs.restore'),
        };
  }
  const [newDirOpen, setNewDirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');

  const load = useCallback(async (targetPath: string) => {
    try {
      const res = await api.get<{ path: string; parent: string; entries: FileEntry[] }>(
        `/files?path=${encodeURIComponent(targetPath)}`,
      );
      setPath(res.path);
      setDirectory(res.path);
      setFilter('');
      setParent(res.parent);
      setEntries(res.entries || []);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load('');
  }, [load]);

  async function openEntry(entry: FileEntry) {
    if (entry.is_dir) {
      void load(entry.path);
      return;
    }
    try {
      const res = await api.get<{ path: string; content: string; revision: string }>(
        `/files/read?path=${encodeURIComponent(entry.path)}`,
      );
      setInitial(res.content);
      setEditing(res);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      await api.post('/files/edit', {
        action: 'save',
        path: editing.path,
        content: editing.content,
        revision: editing.revision,
      });
      toast.success(t('common.save'));
      setEditing(null);
      void load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function createDir() {
    if (!newDirName.trim()) return;
    const value = newDirName.trim();
    if (/[\\/]/.test(value) || value === '.' || value === '..') return toast.error(t('fs.invalid'));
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
      void load(directory);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader className="flex-wrap">
          <div className="flex min-w-[240px] flex-1 items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              disabled={!parent}
              onClick={() => parent && void load(parent)}
            >
              <ArrowUp />
            </Button>
            <Input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void load(path)}
              className="font-mono tabular-nums"
            />
          </div>
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('common.search')}
            className="max-w-[190px]"
          />
          <Button variant="outline" onClick={() => void listVersions()}>
            {t('fs.bin')}
          </Button>
          <Button variant="outline" disabled={!directory} onClick={() => openDialog('create')}>
            {t('fs.create')}
          </Button>
          <Button variant="outline" disabled={!directory} onClick={() => openDialog('mkdir')}>
            <FolderPlus />
            {t('fs.mkdir')}
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('fs.size')}</TableHead>
                <TableHead>{t('fs.modified')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-10 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((entry) => (
                  <TableRow key={entry.path}>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => void openEntry(entry)}
                        className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground hover:text-primary"
                      >
                        {entry.is_dir ? (
                          <Folder className="size-4 text-primary" />
                        ) : (
                          <FileText className="size-4 text-muted-foreground" />
                        )}
                        <span>{entry.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {entry.is_dir ? '—' : formatBytes(entry.size)}
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatTimestamp(entry.modified)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => openDialog('rename', entry)}>
                        {t('fs.rename')}
                      </Button>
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
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={versions !== null} onOpenChange={(o) => !o && setVersions(null)}>
        <DialogContent className="max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{t('fs.bin')}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] divide-y divide-border overflow-y-auto">
            {!versions?.length && <div>{t('common.empty')}</div>}
            {versions?.map((row) => (
              <div key={row.id} className="flex items-center gap-4 py-3">
                <div className="flex-1 break-all">
                  <div className="font-mono tabular-nums">{row.path}</div>
                  <div className="text-xs text-muted-foreground">
                    {formatTimestamp(row.time)} · {t(row.history ? 'fs.history' : 'fs.trash')}
                  </div>
                </div>
                <AsyncButton
                  variant="outline"
                  size="sm"
                  confirm={restoreConfirm(row)}
                  onClick={() => mutate('restore', row.id)}
                >
                  {t(row.history ? 'fs.copy' : 'fs.restore')}
                </AsyncButton>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!editing}
        onOpenChange={(o) => {
          if (!o) void closeEditor();
        }}
      >
        <DialogContent className="max-w-[760px]">
          <DialogHeader>
            <DialogTitle className="font-mono text-base tabular-nums">{editing?.path}</DialogTitle>
          </DialogHeader>
          <Textarea
            value={editing?.content || ''}
            onChange={(e) => editing && setEditing({ ...editing, content: e.target.value })}
            className="min-h-[380px] font-mono text-sm tabular-nums"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => void closeEditor()}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={saveEdit}>
              <Save />
              {t('common.save')}
            </AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newDirOpen} onOpenChange={setNewDirOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(NAME_ACTION_LABELS[mode])}</DialogTitle>
          </DialogHeader>
          <Input
            value={newDirName}
            onChange={(e) => setNewDirName(e.target.value)}
            placeholder={t('fs.namePlaceholder')}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewDirOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={createDir}>{t('common.confirm')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
