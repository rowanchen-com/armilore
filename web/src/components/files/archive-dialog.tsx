import { useCallback, useMemo, useState } from 'react';
import { CaretLeft, CaretRight, File, FileArchive, Folder } from '@phosphor-icons/react';
import { validFileName } from './file-name';
import { ServerPathField } from '@/components/common/server-path-field';
import type { SubmittedTask } from '@/lib/tasks/status';
import { checkedTask } from '@/lib/tasks/upload';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, ApiRequestError } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useDestination } from './use-destination';
import { DownloadButton } from '@/components/common/download-button';
import type { FileEntry } from './types';

interface Props {
  entry: FileEntry;
  directory: string;
  onClose: () => void;
  onQueued: (task: SubmittedTask, directory: string) => void;
}

type Manifest = { revision: string; entries: string[] };
const PAGE_SIZE = 80;

export function ArchiveDialog({ entry, directory, onClose, onQueued }: Props) {
  const { locale, t } = useI18n();
  const [manifest, setManifest] = useState<Manifest>();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [separate, setSeparate] = useState(true);
  const [targetDir, setTargetDir] = useState(directory);
  const [draft, setFolder] = useState<string | null>(null);
  const stem =
    entry.name.replace(/\.(?:tar\.(?:gz|bz2|xz|zst)|tar|tgz|zip|gz|7z)$/i, '') || 'archive';

  const load = useCallback(
    async (read: PollFetcher) => {
      const data = await read<Manifest>('/files/archive?path=' + encodeURIComponent(entry.path));
      setManifest(data);
      setPage(0);
    },
    [entry.path],
  );
  const { loadError, loading, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  const members = manifest?.entries ?? [];
  const search = query.trim().toLowerCase();
  const visible = search ? members.filter((path) => path.toLowerCase().includes(search)) : members;
  const last = Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const candidate = (draft ?? stem).trim();
  const invalid = separate && !validFileName(candidate);
  const targets = useMemo(() => {
    if (!manifest || invalid) return [];
    if (separate) return [{ name: candidate, is_dir: true }];
    return Array.from(
      new Set(manifest.entries.map((path) => path.split('/')[0]).filter(Boolean)),
      (name) => ({ name }),
    );
  }, [manifest, invalid, separate, candidate]);
  const suggest = separate && draft === null;
  const target = targetDir.trim() ? targetDir : '';
  const lookup = useDestination(
    target,
    targets,
    suggest ? 'create' : 'exclusive',
    target === directory && (draft === null || !separate) ? 0 : 180,
  );
  const folder = draft ?? lookup.copies?.get(candidate) ?? stem;
  const name = folder.trim();
  const conflict = !suggest && !!(lookup.list?.entries.length || lookup.list?.blocked?.length);
  const capacity = lookup.list?.capacity;
  const disabled =
    !!loadError || loading || !manifest || invalid || conflict || !lookup.list || capacity === 0;

  async function extract() {
    if (!manifest || disabled || !lookup.list) return;
    const dir = lookup.list.path;
    try {
      const task = await api.post<SubmittedTask>('/files/extract', {
        path: entry.path,
        revision: manifest.revision,
        dir,
        folder: separate ? name : undefined,
      });
      onQueued(checkedTask(task, t), dir);
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        lookup.refresh();
        refresh();
        throw new Error(t('fs.packConflict'));
      }
      throw err;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <FileArchive className="size-5 shrink-0 text-primary" />
            <span className="truncate" title={entry.name}>
              {entry.name}
            </span>
            <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
              {formatBytes(entry.size)}
            </span>
          </DialogTitle>
          <DialogDescription>{t('fs.archiveHint')}</DialogDescription>
        </DialogHeader>
        {loadError ? (
          <div role="alert" className="space-y-3 rounded-md border p-4 text-sm">
            <p className="break-words text-destructive">{loadError}</p>
            <Button size="sm" variant="outline" onClick={refresh}>
              {t('common.refresh')}
            </Button>
          </div>
        ) : !manifest || loading ? (
          <div className="flex h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            {t('common.loading')}
          </div>
        ) : (
          <div className="min-w-0 space-y-3">
            <div className="flex items-center gap-2">
              <Input
                type="search"
                placeholder={t('fs.archiveFilter')}
                aria-label={t('fs.archiveFilter')}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
              />
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {visible.length} / {members.length}
              </span>
            </div>
            <div className="overflow-hidden rounded-md border">
              <ul
                key={query + ':' + current}
                className="max-h-[min(28dvh,280px)] divide-y overflow-y-auto text-sm"
              >
                {visible.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((path, i) => (
                  <li key={i} className="flex items-center gap-2 px-3 py-1.5">
                    {path.endsWith('/') ? (
                      <Folder className="size-4 shrink-0 text-primary" />
                    ) : (
                      <File className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span dir="auto" className="break-all font-mono text-xs select-text">
                      {path}
                    </span>
                  </li>
                ))}
                {!visible.length && (
                  <li className="py-4 text-center text-muted-foreground">{t('common.empty')}</li>
                )}
              </ul>
              {last > 0 && (
                <div className="flex items-center justify-end gap-2 border-t p-1">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={current === 0}
                    aria-label={t('common.previousPage')}
                    onClick={() => setPage(current - 1)}
                  >
                    <CaretLeft />
                  </Button>
                  <span className="text-xs tabular-nums">
                    {current + 1} / {last + 1}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={current === last}
                    aria-label={t('common.nextPage')}
                    onClick={() => setPage(current + 1)}
                  >
                    <CaretRight />
                  </Button>
                </div>
              )}
            </div>
            <ServerPathField
              directory
              initial={directory}
              label={t('fsx.batchTargetDir')}
              value={targetDir}
              onChange={setTargetDir}
              shortcuts={[directory]}
            />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {[true, false].map((value) => (
                <label key={String(value)} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="extract-destination"
                    className="accent-primary"
                    checked={separate === value}
                    onChange={() => setSeparate(value)}
                  />
                  {t(value ? 'fs.unpackFolder' : 'fs.extract')}
                </label>
              ))}
            </div>
            {separate && (
              <Input
                value={folder}
                aria-label={t('fs.unpackFolder')}
                aria-invalid={invalid || conflict}
                onChange={(e) => setFolder(e.target.value)}
                className="font-mono"
              />
            )}
            {(capacity != null || lookup.error || conflict || lookup.busy) && (
              <div
                className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground"
                aria-live="polite"
              >
                {lookup.busy && <Spinner className="size-4" />}
                {capacity != null && (
                  <span className="tabular-nums" title={capacity.toLocaleString(locale) + ' B'}>
                    {t('fs.fetchCapacity', { size: formatBytes(capacity) })}
                  </span>
                )}
                <Button variant="link" size="sm" disabled={lookup.busy} onClick={lookup.refresh}>
                  {t('common.refresh')}
                </Button>
              </div>
            )}
            {(!target || capacity === 0) && (
              <p role="alert" className="text-sm text-destructive">
                {t(!target ? 'fs.missingParent' : 'fs.uploadSpace')}
              </p>
            )}
            {lookup.error && (
              <p role="alert" className="text-sm text-destructive">
                {lookup.error}
              </p>
            )}
            {(invalid || conflict) && (
              <p role="alert" className="text-sm text-destructive">
                {t(invalid ? 'fs.invalid' : separate ? 'fs.packExists' : 'fs.unpackConflict')}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          <DownloadButton
            variant="outline"
            source={{ ...entry, revision: manifest?.revision ?? entry.revision }}
          />
          <AsyncButton disabled={disabled} onClick={extract}>
            {t('fs.unpack')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
