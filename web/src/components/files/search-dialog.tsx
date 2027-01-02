import { useRef, useState } from 'react';
import {
  CaretLeft,
  CaretRight,
  FileText,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  Stop,
} from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { useFileSearch, type Options, type SearchHit } from './use-file-search';
import type { FileEntry, FileMatch } from './types';

interface Props {
  open: boolean;
  dir: string;
  showHidden: boolean;
  reading: string;
  onClose: () => void;
  onOpen: (entry: FileEntry, hit: FileMatch) => Promise<void>;
  onNavigate: (targetDir: string, path?: string) => void;
}

const PAGE_SIZE = 40;
const initial: Options = {
  query: '',
  mode: 'names',
  extensions: '',
  kind: '',
  recursive: true,
  case_sensitive: false,
  regex: false,
};

function Match({ hit }: { hit: Extract<SearchHit, { match_type: 'content' }> }) {
  const [start, length] = hit.mark;
  return (
    <code className="mt-1 block whitespace-pre-wrap break-all text-xs leading-5 text-muted-foreground">
      {hit.snippet.slice(0, start)}
      <mark className="rounded-sm bg-amber-200 text-amber-950 dark:bg-amber-400/35 dark:text-amber-100">
        {hit.snippet.slice(start, start + length) || '▏'}
      </mark>
      {hit.snippet.slice(start + length)}
    </code>
  );
}

export function FileSearchDialog({
  open,
  dir,
  showHidden,
  reading,
  onClose,
  onOpen,
  onNavigate,
}: Props) {
  const { t, locale } = useI18n();
  const [options, setOptions] = useState(initial);
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const scrollTop = useRef(0);
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const { results, state, error, search, reset, stop } = useFileSearch(dir, showHidden);
  const running = state === 'running';
  const placeholder = t(
    options.mode === 'names'
      ? 'fs.namePlaceholder'
      : options.mode === 'content'
        ? 'fsx.searchContent'
        : 'fsx.searchPlaceholder',
  );
  const hits = results?.items ?? [];
  const pages = Math.ceil(hits.length / PAGE_SIZE);
  const current = Math.max(0, Math.min(page, pages - 1));
  const visible = hits.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  function update(change: Partial<Options>) {
    reset();
    jump(0);
    setOptions((previous) => ({ ...previous, ...change }));
  }
  function jump(index: number) {
    setActiveRow(null);
    setPage(index);
    list.current?.scrollTo({ top: 0 });
  }
  function exit() {
    stop();
    setActiveRow(null);
    onClose();
  }
  function reveal(hit: SearchHit) {
    exit();
    const separator = hit.path.startsWith('/') ? '/' : '\\';
    const end = hit.path.lastIndexOf(separator);
    const parent = hit.path.slice(0, end + 1);
    onNavigate(parent, hit.path);
  }
  function select(hit: SearchHit, index: number) {
    if (hit.match_type === 'content') {
      stop();
      setActiveRow(index);
      scrollTop.current = list.current?.scrollTop ?? 0;
      void onOpen(hit, { revision: hit.content_revision, from: hit.from, to: hit.to });
    } else if (hit.is_dir) {
      exit();
      onNavigate(hit.path);
    } else reveal(hit);
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && exit()}>
      <DialogContent
        className="flex max-h-[86dvh] max-w-3xl flex-col"
        onOpenAutoFocus={(event) => {
          // Opening a match temporarily unmounts this dialog's portal.
          if (activeRow === null || !list.current) return;
          const button = list.current.querySelector<HTMLButtonElement>('button[data-current]');
          if (!button) return;
          event.preventDefault();
          list.current.scrollTop = scrollTop.current;
          button.focus({ preventScroll: true });
          button.scrollIntoView({ block: 'nearest' });
        }}
      >
        <DialogHeader className="mb-3 shrink-0">
          <DialogTitle>{t('fsx.search')}</DialogTitle>
          <DialogDescription title={dir} className="truncate font-mono text-xs">
            {dir}
          </DialogDescription>
        </DialogHeader>
        <form
          className="min-h-0 shrink-0 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (running || reading || !options.query.trim()) return;
            jump(0);
            void search(options);
          }}
        >
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Input
                value={options.query}
                autoFocus={activeRow === null}
                autoComplete="off"
                spellCheck={false}
                disabled={!!reading}
                maxLength={128}
                className="pr-[74px]"
                onChange={(event) => update({ query: event.target.value })}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing && event.key === 'Enter')
                    event.preventDefault();
                }}
                aria-label={placeholder}
                placeholder={placeholder}
              />
              <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
                {(
                  [
                    ['case_sensitive', 'Aa', 'fs.caseSensitive'],
                    ['regex', '.*', 'fs.regex'],
                  ] as const
                ).map(([key, text, label]) => (
                  <button
                    key={key}
                    type="button"
                    title={t(label)}
                    aria-label={t(label)}
                    aria-pressed={options[key]}
                    disabled={!!reading}
                    className="size-7 cursor-pointer rounded font-mono text-sm text-muted-foreground hover:bg-muted aria-pressed:bg-primary/15 aria-pressed:text-foreground"
                    onClick={() => update({ [key]: !options[key] })}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
            {running ? (
              <Button key="stop" type="button" variant="outline" onClick={stop}>
                <Stop />
                {t('common.cancel')}
              </Button>
            ) : (
              <Button key="search" type="submit" disabled={!!reading || !options.query.trim()}>
                <MagnifyingGlass />
                {t('fsx.search')}
              </Button>
            )}
          </div>
          <fieldset className="flex min-w-0 flex-wrap items-center gap-2" disabled={!!reading}>
            <div className="flex max-w-full flex-wrap rounded-md bg-muted p-0.5">
              {(
                [
                  ['names', 'fs.searchNames'],
                  ['content', 'fsx.searchContent'],
                  ['both', 'fs.searchBoth'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={options.mode === mode}
                  className="cursor-pointer rounded px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                  onClick={() =>
                    update({
                      mode,
                      kind: mode === 'content' && options.kind === 'directory' ? '' : options.kind,
                    })
                  }
                >
                  {t(label)}
                </button>
              ))}
            </div>
            <NativeSelect
              size="sm"
              wrapperClassName="w-auto"
              aria-label={t('fs.entryType')}
              value={options.kind}
              onChange={(event) =>
                update(
                  event.target.value === 'directory'
                    ? { kind: 'directory', extensions: '', mode: 'names' }
                    : { kind: event.target.value },
                )
              }
            >
              <NativeSelectOption value="">{t('common.all')}</NativeSelectOption>
              <NativeSelectOption value="file">{t('fs.file')}</NativeSelectOption>
              <NativeSelectOption value="directory">{t('fs.folder')}</NativeSelectOption>
            </NativeSelect>
            <Input
              disabled={options.kind === 'directory'}
              value={options.extensions}
              onChange={(e) => update({ extensions: e.target.value })}
              className="h-8 min-w-32 flex-1 text-xs"
              autoComplete="off"
              maxLength={128}
              aria-label={t('fs.searchExt')}
              placeholder={t('fs.searchExt')}
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-xs">
              <NativeInput
                type="checkbox"
                className="accent-primary"
                checked={options.recursive}
                onChange={(event) => update({ recursive: event.target.checked })}
              />
              {t('fs.searchSubdirs')}
            </label>
          </fieldset>
        </form>
        <div
          className="mt-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
          role="status"
        >
          {running && <Spinner className="size-4" />}
          {state === 'stopped' && <span>{t('common.stopped')}</span>}
          {results && (
            <>
              <span className="font-medium text-foreground">
                {t('fsx.searchHits', { count: hits.length })}
              </span>
              <span>
                {t('fs.searchVisited', { count: results.visited.toLocaleString(locale) })}
              </span>
              {!!results.large && <span>{t('fs.searchLarge', { count: results.large })}</span>}
              {!!results.binary && <span>{t('fs.searchBinary', { count: results.binary })}</span>}
              {!!results.skipped && <span>{t('fs.sizeSkipped', { count: results.skipped })}</span>}
            </>
          )}
          {state === 'idle' && options.mode !== 'names' && <span>{t('fs.searchScope')}</span>}
          {results?.truncated && (
            <span className="font-medium text-amber-700 dark:text-amber-300">
              {t('fs.searchLimit', { count: hits.length })}
            </span>
          )}
        </div>
        {error && (
          <p role="alert" className="mt-2 break-words text-sm text-destructive">
            {error}
          </p>
        )}
        {hits.length > 0 && (
          <div
            ref={list}
            className="mt-3 min-h-24 max-h-[48dvh] divide-y overflow-y-auto overscroll-contain rounded-md border"
          >
            {visible.map((hit, index) => (
              <div
                key={hit.path + ':' + hit.line}
                className="flex min-w-0 items-center gap-1 px-3 hover:bg-muted/60 focus-within:bg-muted/60"
              >
                <button
                  type="button"
                  disabled={!!reading}
                  className="min-w-0 flex-1 cursor-pointer py-2 text-left"
                  title={
                    hit.match_type === 'content'
                      ? t('common.edit')
                      : hit.is_dir
                        ? t('fs.open')
                        : t('fs.reveal')
                  }
                  data-current={activeRow === index || undefined}
                  onClick={() => select(hit, index)}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {reading === hit.path && activeRow === index ? (
                      <Spinner className="size-4" />
                    ) : hit.is_dir ? (
                      <Folder className="size-4 shrink-0 text-primary" />
                    ) : (
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate text-sm font-medium">{hit.name}</span>
                    {hit.match_type === 'content' && (
                      <span className="shrink-0 font-mono text-xs text-primary">L{hit.line}</span>
                    )}
                  </span>
                  <span
                    className="mt-0.5 block truncate font-mono text-xs text-muted-foreground"
                    title={hit.path}
                  >
                    {hit.path}
                  </span>
                  {hit.match_type === 'content' && <Match hit={hit} />}
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={t('fs.reveal')}
                  aria-label={t('fs.reveal')}
                  disabled={!!reading}
                  onClick={() => reveal(hit)}
                >
                  <FolderOpen />
                </Button>
              </div>
            ))}
          </div>
        )}
        {pages > 1 && (
          <div className="mt-3 flex shrink-0 items-center justify-end gap-2 text-xs tabular-nums">
            <Button
              size="icon-xs"
              variant="outline"
              disabled={!!reading || !current}
              aria-label={t('common.previousPage')}
              onClick={() => jump(current - 1)}
            >
              <CaretLeft />
            </Button>
            {current + 1} / {pages}
            <Button
              size="icon-xs"
              variant="outline"
              disabled={!!reading || current + 1 === pages}
              aria-label={t('common.nextPage')}
              onClick={() => jump(current + 1)}
            >
              <CaretRight />
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
