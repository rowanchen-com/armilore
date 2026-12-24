import { useCallback, useEffect, useState } from 'react';
import { ArrowUp, FileText, Folder, FolderPlus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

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
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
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

const CONFIRM_ACTION_LABELS: Record<ConfirmAction, MessageKey> = {
  delete: 'fs.delete',
  restore: 'fs.restore',
};

export function FilesPage() {
  const { t } = useI18n();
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
  function closeEditor() {
    if (!editing || editing.content === initial || window.confirm(t('fs.discard')))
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
      toast.error(String(e));
    }
  }
  async function mutate(action: ConfirmAction, target: string, label: string) {
    if (!window.confirm(`${t(CONFIRM_ACTION_LABELS[action])} · ${label}?`)) return;
    try {
      await api.post('/files/edit', { action, path: target, confirm: true });
      if (action === 'restore') await listVersions();
      await load(directory);
      toast.success(t('common.success'));
    } catch (e) {
      toast.error(String(e));
    }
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
      toast.error(String(err));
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
      toast.error(String(err));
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
      toast.error(String(err));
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
      toast.error(String(err));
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
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('fs.delete')}
                        onClick={() => void mutate('delete', entry.path, entry.name)}
                      >
                        <Trash2 className="text-destructive" />
                      </Button>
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
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void mutate('restore', row.id, row.path)}
                >
                  {t(row.history ? 'fs.copy' : 'fs.restore')}
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editing} onOpenChange={(o) => !o && closeEditor()}>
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
            <Button variant="outline" onClick={closeEditor}>
              {t('common.cancel')}
            </Button>
            <Button onClick={saveEdit}>
              <Save />
              {t('common.save')}
            </Button>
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
            <Button onClick={createDir}>{t('common.confirm')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
