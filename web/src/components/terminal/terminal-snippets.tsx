import { useState } from 'react';
import { Code, Play, Plus, TextT, Trash, X } from '@phosphor-icons/react';

import { SearchField } from '@/components/common/search-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';

interface Snippet {
  id: string;
  name: string;
  command: string;
}

const STORAGE_KEY = 'armilore_term_snippets_v1';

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
  { id: 'nginx', name: 'Nginx Test', command: 'nginx -t' },
];

function loadSnippets(): Snippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SNIPPETS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is Snippet =>
          item &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.command === 'string',
      );
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_SNIPPETS;
}

function saveSnippets(items: Snippet[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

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
  const [items, setItems] = useState<Snippet[]>(loadSnippets);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');

  const term = query.trim().toLowerCase();
  const visible = term
    ? items.filter(
        (item) =>
          item.name.toLowerCase().includes(term) || item.command.toLowerCase().includes(term),
      )
    : items;

  function addSnippet(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanCmd = command.trim();
    if (!cleanName || !cleanCmd) return;
    const next: Snippet[] = [
      { id: String(Date.now()), name: cleanName, command: cleanCmd },
      ...items,
    ];
    setItems(next);
    saveSnippets(next);
    setName('');
    setCommand('');
    setAdding(false);
  }

  function removeSnippet(id: string) {
    const next = items.filter((item) => item.id !== id);
    setItems(next);
    saveSnippets(next);
  }

  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-border/80 bg-card lg:w-76 lg:border-t-0 lg:border-l">
      <div className="flex items-center justify-between gap-2 border-b border-border/80 px-3 py-2.5">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Code className="size-4 text-primary" />
          {t('term.snippets')}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={adding ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => setAdding((v) => !v)}
          >
            <Plus className="size-3" />
            {t('term.addSnippet')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {adding && (
        <form
          onSubmit={addSnippet}
          className="space-y-2 border-b border-border/80 bg-muted/25 p-3 text-xs"
        >
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('term.snippetName')}
            className="h-8 text-xs"
            maxLength={60}
            required
          />
          <Input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={t('term.snippetCommand')}
            className="h-8 font-mono text-xs"
            maxLength={500}
            required
          />
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="ghost" size="xs" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" size="xs" disabled={!name.trim() || !command.trim()}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      )}

      <div className="border-b border-border/70 p-2.5">
        <SearchField
          size="sm"
          label={t('term.snippets')}
          value={query}
          onChange={setQuery}
          className="w-full"
        />
      </div>

      <div className="min-h-0 flex-1 divide-y divide-border/70 overflow-y-auto">
        {visible.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">{t('common.empty')}</p>
        ) : (
          visible.map((item) => (
            <div key={item.id} className="group space-y-1.5 px-3 py-2.5 transition-colors hover:bg-muted/35">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs font-medium text-foreground">
                  {item.name}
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
                    <Play className="size-3 text-success" />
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
                    <TextT className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    title={t('common.delete')}
                    aria-label={t('common.delete') + ' · ' + item.name}
                    onClick={() => removeSnippet(item.id)}
                  >
                    <Trash className="size-3 text-muted-foreground hover:text-destructive" />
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
