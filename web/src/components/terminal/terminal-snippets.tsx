import { useCallback, useState } from 'react';
import {
  ArrowsClockwise,
  PencilSimple,
  Code,
  Play,
  Plus,
  TextT,
  Trash,
  X,
} from '@phosphor-icons/react';

import { downloadLog } from '@/lib/download-log';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { SearchField } from '@/components/common/search-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';

import { toast } from 'sonner';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';

interface Snippet {
  group?: string;
  id: string;
  name: string;
  command: string;
}

interface Library {
  revision: number;
  items: Snippet[];
}
const endpoint = '/terminal/snippets';

const DEFAULT_SNIPPETS: Snippet[] = [
  { id: 'disk', name: 'Disk Usage', command: 'df -h' },
  { id: 'mem', name: 'Memory & Load', command: 'free -h && uptime' },
  { id: 'ports', name: 'Listening Ports', command: 'ss -tulpn' },
  { id: 'failed', name: 'Failed Units', command: 'systemctl --failed' },
  {
    id: 'docker',
    name: 'Docker Containers',
    command: 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"',
  },
  { id: 'compose', name: 'Compose Projects', command: 'docker compose ls' },
];

export function TerminalSnippetsPanel({
  connected,
  onRun,
  onInsert,
  onClose,
}: {
  connected: boolean;
  onRun: (command: string) => void;
  onInsert: (command: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { session } = useAuth();
  const path = endpoint + ':' + session?.user.id;
  const [library, setLibrary] = useState(() => getCachedResponse<Library>(path));
  const [editing, setEditing] = useState<Snippet>();
  const [pending, setPending] = useState<string>();
  const load = useCallback(
    async (read: PollFetcher) => {
      const next = await read<Library>(endpoint, path);
      setLibrary((prev) => (prev && prev.revision > next.revision ? prev : next));
    },
    [path],
  );
  const { refresh, loading, loadError } = usePolling(load, { pollMs: 0 });
  const items = library?.revision === 0 ? DEFAULT_SNIPPETS : (library?.items ?? []);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');

  const [group, setGroup] = useState('');
  const [filter, setFilter] = useState('');
  const term = query.trim().toLowerCase();
  const visible = items.filter(
    (i) =>
      (!filter || i.group === filter) &&
      [i.name, i.group, i.command].some((s) => s?.toLowerCase().includes(term)),
  );
  const groups = [...new Set(items.map((i) => i.group ?? '').filter(Boolean))].sort();
  async function importItems(file: File) {
    try {
      if (file.size > 524288) throw Error();
      const input = JSON.parse(await file.text());
      if (!Array.isArray(input) || !input.length || input.length + items.length > 256)
        throw Error();
      const next = input.map(({ group = '', name, command }) => {
        if (![group, name, command].every((k) => typeof k === 'string')) throw Error();
        return {
          id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
          group,
          name,
          command,
        };
      });
      if (
        await confirm({
          title: t('dk.tpl.import') + ' · ' + next.length,
          description: next.map((i) => i.name + ' · ' + i.command).join('\n'),
        })
      ) {
        if (await save([...items, ...next], 'import')) setFilter('');
      }
    } catch {
      toast.error(t('term.invalid'));
    }
  }

  function edit(item?: Snippet) {
    setGroup(item?.group ?? filter);
    setName(item?.name ?? '');
    setCommand(item?.command ?? '');
    setEditing(item);
    setAdding(true);
  }

  async function save(next: Snippet[], key: string) {
    if (!library || pending) return false;
    setPending(key);
    try {
      const revision = await api.put<number>(
        endpoint,
        { revision: library.revision, items: next },
        true,
      );
      const updated = { items: next, revision };
      setLibrary(updated);
      setCachedResponse(path, updated);
      toast.success(t('term.libraryUpdated'));
      return true;
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 409) {
        toast.error(t('term.libraryChanged'));
        refresh();
      } else toast.error(errorMessage(error));
      return false;
    } finally {
      setPending(undefined);
    }
  }

  async function addSnippet(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !command.trim()) return;
    if (
      editing &&
      !items.some(
        (i) => i.id === editing.id && i.command === editing.command && i.name === editing.name,
      )
    ) {
      toast.error(t('term.libraryChanged'));
      return;
    }
    const item = {
      id: editing?.id ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
      group: group.trim(),
      name: name.trim(),
      command: command.trim(),
    };
    const next = editing ? items.map((i) => (i.id === item.id ? item : i)) : [item, ...items];
    if (await save(next, 'save')) {
      setAdding(false);
      setFilter('');
      setEditing(undefined);
      setQuery('');
    }
  }

  async function removeSnippet(item: Snippet) {
    if (
      !(await confirm({
        title: t('common.delete') + ' · ' + item.name,
        description: item.command,
        confirmText: t('common.delete'),
        destructive: true,
      }))
    )
      return;
    if (
      (await save(
        items.filter((i) => i.id !== item.id),
        item.id,
      )) &&
      editing?.id === item.id
    )
      setAdding(false);
  }

  return (
    <aside className="flex max-h-[55%] w-full shrink-0 flex-col overflow-auto lg:max-h-none border-t border-border/80 bg-card lg:w-76 lg:border-t-0 lg:border-l">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 px-3 py-2.5">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Code className="size-4 text-primary" />
          {t('term.snippets')}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={loading || !!pending}
            aria-label={t('common.refresh')}
            onClick={refresh}
          >
            <ArrowsClockwise />
          </Button>
          <Button
            type="button"
            disabled={!library || pending === 'save'}
            variant={adding ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => (adding && !editing ? setAdding(false) : edit())}
          >
            <Plus />
            {t('term.addSnippet')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
      </div>

      {adding && (
        <form
          onSubmit={addSnippet}
          className="space-y-2 border-b border-border/80 bg-muted/25 p-3 text-xs"
        >
          <fieldset disabled={pending === 'save'} className="space-y-2">
            <Input
              aria-label={t('nodes.group')}
              placeholder={t('nodes.group')}
              value={group}
              maxLength={60}
              onChange={(e) => setGroup(e.target.value)}
            />
            <Input
              aria-label={t('term.snippetName')}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('term.snippetName')}
              className="h-8 text-xs"
              maxLength={60}
              required
            />
            <Input
              aria-label={t('term.snippetCommand')}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={t('term.snippetCommand')}
              className="h-8 font-mono text-xs"
              maxLength={4096}
              required
            />
            <div className="flex justify-end gap-1.5">
              <Button type="button" variant="ghost" size="xs" onClick={() => setAdding(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                size="xs"
                disabled={!!pending || !name.trim() || !command.trim()}
              >
                {t('common.save')}
              </Button>
            </div>
          </fieldset>
        </form>
      )}

      <div className="border-b border-border/70 p-2.5">
        <div className="mb-2 flex flex-wrap items-center gap-1">
          <NativeSelect
            className="max-w-32"
            aria-label={t('nodes.group')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <NativeSelectOption value="">{t('common.all')}</NativeSelectOption>
            {groups.map((g) => (
              <NativeSelectOption key={g} value={g}>
                {g}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <label className="cursor-pointer rounded-md px-2 py-1 text-xs hover:bg-accent focus-within:ring-2">
            {t('dk.tpl.import')}
            <Input
              className="sr-only"
              type="file"
              accept=".json"
              disabled={!library || !!pending}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importItems(file);
              }}
            />
          </label>
          <Button
            size="xs"
            variant="ghost"
            disabled={!visible.length}
            onClick={async () => {
              if (
                await confirm({
                  title: t('dk.tpl.export'),
                  description: t('term.snippets') + ' · ' + visible.length,
                })
              )
                downloadLog(JSON.stringify(visible, null, 2), 'snippets.json');
            }}
          >
            {t('dk.tpl.export')}
          </Button>
        </div>
        <SearchField
          size="sm"
          label={t('term.snippets')}
          value={query}
          onChange={setQuery}
          className="w-full"
        />
      </div>

      <div className="min-h-0 flex-1 divide-y divide-border/70 overflow-y-auto">
        {loadError && (
          <p role="alert" className="break-words p-3 text-xs text-destructive">
            {loadError}
          </p>
        )}
        {!library ? (
          loading && <p className="p-3 text-xs">{t('common.loading')}</p>
        ) : visible.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">{t('common.empty')}</p>
        ) : (
          visible.map((item) => (
            <div
              key={item.id}
              className="group space-y-1.5 px-3 py-2.5 transition-colors hover:bg-muted/35"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs font-medium text-foreground">
                  {[item.group, item.name].filter(Boolean).join(' · ')}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={!connected}
                    title={t('term.runSnippet')}
                    aria-label={t('term.runSnippet') + ' · ' + item.name}
                    onClick={() => onRun(item.command)}
                  >
                    <Play className="text-success" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={!connected}
                    title={t('term.insertSnippet')}
                    aria-label={t('term.insertSnippet') + ' · ' + item.name}
                    onClick={() => onInsert(item.command)}
                  >
                    <TextT />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    title={t('common.edit')}
                    aria-label={t('common.edit') + ' · ' + item.name}
                    disabled={pending === 'save'}
                    onClick={() => edit(item)}
                  >
                    <PencilSimple />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={!!pending}
                    title={t('common.delete')}
                    aria-label={t('common.delete') + ' · ' + item.name}
                    onClick={() => void removeSnippet(item)}
                  >
                    <Trash className="text-muted-foreground hover:text-destructive" />
                  </Button>
                </div>
              </div>
              <code
                className="block truncate rounded bg-muted/60 px-2 py-1 font-mono text-xs text-muted-foreground"
                title={item.command}
              >
                {item.command}
              </code>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
