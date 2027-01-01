import { useEffect, useId, useState } from 'react';
import { ArrowUp, File, Folder, FolderOpen } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { apiRequest, errorMessage } from '@/lib/api';
import { agentCall, type AgentTarget } from '@/lib/agent-target';
import { formatBytes } from '@/lib/format';
import { useI18n } from '@/hooks/use-i18n';

type Entry = { name: string; size: number; is_dir: boolean; symlink?: boolean };
type Listing = { path: string; parent?: string; entries: Entry[]; start?: number; more?: boolean };
type Props = {
  label: string;
  value: string;
  onChange: (value: string, kind?: 'directory' | 'file') => void;
  node?: AgentTarget;
  directory?: boolean;
  allowDirectory?: boolean;
  initial?: string;
  placeholder?: string;
  optional?: boolean;
  shortcuts?: string[];
};
const parent = (path: string) => path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';

export function ServerPathField({
  label,
  value,
  onChange,
  node,
  directory,
  allowDirectory,
  initial,
  placeholder,
  optional,
  shortcuts = [],
}: Props) {
  const id = useId();
  const { t } = useI18n();
  // The local files API resolves an empty path to its configured workspace.
  // Only undefined means the picker is closed.
  const [path, setPath] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState({ anchor: '', side: 'at' });
  const filter = node ? '' : query;
  const start = listing?.start ?? offset;
  function open(dest?: string) {
    if (dest === path && !start && !query && !cursor.anchor) return;
    setError('');
    setListing(undefined);
    setOffset(0);
    setCursor({ anchor: '', side: 'at' });
    setQuery('');
    setPath(dest);
  }
  function turn(forward: boolean) {
    if (!listing) return;
    setError('');
    setListing(undefined);
    if (node) setOffset(offset + (forward ? 200 : -200));
    else
      setCursor({
        anchor: listing.entries.at(forward ? -1 : 0)?.name ?? '',
        side: forward ? 'after' : 'before',
      });
  }
  useEffect(() => {
    if (path === undefined) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = window.setTimeout(
      () => {
        const params = new URLSearchParams({
          path,
          ...cursor,
          filter,
          hidden: 'true',
          picker: 'true',
          folders: String(!!directory),
          limit: '200',
        });
        const request = node
          ? agentCall<Listing>(node, 'files.list', { path, offset }, true, signal)
          : apiRequest<Listing>('/files?' + params, { signal, silent: true });
        request
          .then((data) => {
            if (!signal.aborted) setListing(data);
          })
          .catch((err: unknown) => {
            if (!signal.aborted) setError(errorMessage(err));
          });
      },
      filter && !cursor.anchor ? 200 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [path, offset, node, filter, directory, cursor]);
  function pick(dest: string, kind: 'directory' | 'file') {
    onChange(dest, kind);
    open();
  }
  const here = listing?.path || path || '/';
  const entries = listing?.entries.filter(
    (entry) =>
      !entry.symlink &&
      (!directory || entry.is_dir) &&
      (!node || entry.name.toLowerCase().includes(query.toLowerCase())),
  );
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id}>{label}</label>
      <div className="flex min-w-0 gap-2">
        <Input
          id={id}
          required={!optional}
          pattern="/.*"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder || initial || '/'}
          className="min-w-0 font-mono"
        />
        <Button
          type="button"
          variant="outline"
          aria-label={t('containers.browse') + ' · ' + label}
          onClick={() =>
            open(
              value.startsWith('/')
                ? directory || shortcuts.includes(value)
                  ? value
                  : parent(value)
                : initial || (node ? '/' : ''),
            )
          }
        >
          <FolderOpen />
          {t('containers.browse')}
        </Button>
      </div>
      <DialogPresence>
        {path !== undefined && (
          <Dialog
            open
            onOpenChange={(show) => {
              if (!show) open();
            }}
          >
            <DialogContent
              className="max-w-xl"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {node ? node.name + ' · ' : ''}
                  {label}
                </DialogTitle>
              </DialogHeader>
              {shortcuts.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {shortcuts.map((dir) => (
                    <Button
                      type="button"
                      size="xs"
                      variant={here === dir ? 'secondary' : 'outline'}
                      key={dir}
                      title={dir}
                      className="min-w-0 max-w-full"
                      onClick={() => open(dir)}
                    >
                      <Folder className="size-3.5" />
                      <span className="truncate">{dir}</span>
                    </Button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  title={t('fs.up')}
                  aria-label={t('fs.up')}
                  disabled={
                    here === '/' || listing?.parent === '' || (!!node && shortcuts.includes(here))
                  }
                  onClick={() => open(listing?.parent ?? parent(here))}
                >
                  <ArrowUp />
                </Button>
                <code className="min-w-0 truncate text-sm" title={here} dir="rtl">
                  <bdi>{here}</bdi>
                </code>
              </div>
              <Input
                className="my-2"
                type="search"
                placeholder={t('containers.pathFilter')}
                value={query}
                onChange={(e) => {
                  if (!node) {
                    setCursor({ anchor: '', side: 'at' });
                    setListing(undefined);
                    setError('');
                  }
                  setQuery(e.target.value);
                }}
              />
              <div
                className="h-[min(36vh,320px)] overflow-y-auto rounded-md border p-1 text-sm"
                aria-live="polite"
              >
                {entries?.map((entry) => {
                  const dest = here.replace(/\/+$/, '') + '/' + entry.name;
                  return (
                    <button
                      key={entry.name}
                      type="button"
                      className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:bg-accent"
                      onClick={() => (entry.is_dir ? open(dest) : pick(dest, 'file'))}
                    >
                      {entry.is_dir ? (
                        <Folder className="size-4 shrink-0 text-primary" />
                      ) : (
                        <File className="size-4 shrink-0" />
                      )}
                      <span className="min-w-0 flex-1 truncate" title={entry.name}>
                        {entry.name}
                      </span>
                      {!entry.is_dir && (
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatBytes(entry.size)}
                        </span>
                      )}
                    </button>
                  );
                })}
                {!entries?.length && (
                  <p className="p-4 text-center break-words text-muted-foreground">
                    {error || t(listing ? 'common.empty' : 'common.loading')}
                  </p>
                )}
              </div>
              <DialogFooter>
                {!node && error && !!path && (
                  <Button type="button" variant="outline" onClick={() => open('')}>
                    <FolderOpen />
                    {t('containers.workdir')}
                  </Button>
                )}
                {(!!start || listing?.more) && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!start || !listing}
                      onClick={() => turn(false)}
                    >
                      {t('common.previousPage')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!listing?.more}
                      onClick={() => turn(true)}
                    >
                      {t('common.nextPage')}
                    </Button>
                  </>
                )}
                <Button type="button" className="ml-auto" variant="outline" onClick={() => open()}>
                  {t('common.cancel')}
                </Button>
                {(directory || allowDirectory) && (
                  <Button type="button" disabled={!listing} onClick={() => pick(here, 'directory')}>
                    {t('containers.chooseFolder')}
                  </Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </div>
  );
}
