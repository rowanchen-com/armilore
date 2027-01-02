import { useEffect, useState } from 'react';
import { ArrowsClockwise, MagnifyingGlass, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import {
  mutate,
  scan,
  remainingTtl,
  ttlLabel,
  type Change,
  type ScanPage,
  type Selection,
  type Target,
} from './data';
import { KeyDialog } from './key-dialog';

interface Props {
  profile: Target['profile'];
  initialDb: number;
  onDbChange: (db: number) => void;
  working: boolean;
  setWorking: (value: boolean) => void;
}
interface Browse {
  db: number;
  pattern: string;
  kind?: string;
  cursors: string[];
}
export function KeyBrowser({ profile, working, setWorking, initialDb, onDbChange }: Props) {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState<Browse>({ db: initialDb, pattern: '', cursors: [] });
  const [count, setCount] = useState<number | null>(null);
  const [response, receive] = useState<{
    query: Browse;
    page?: ScanPage & { receivedAt: number };
    error?: string;
  }>();
  const [now, tick] = useState(0);
  const [selection, select] = useState<Selection>();
  const { db, cursors, pattern } = query;
  const page = response?.query === query ? response.page : undefined;
  const error = response?.query === query ? response.error : undefined;
  const loading = !page && !error;
  const elapsed = page ? Math.max(0, now - page.receivedAt) : 0;
  const pickedRow =
    selection && selection.action !== 'create'
      ? page?.keys.find((row) => row.key === selection.row.key)
      : undefined;
  const countdown = page?.keys.some((row) => row.ttl_ms > elapsed);
  useEffect(() => {
    if (!countdown) return;
    const timer = window.setInterval(() => tick(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);
  const target = { profile, db, server_id: page?.server_id };
  const label = profile.name + '/DB' + db;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void scan(
      { profile, db: query.db },
      query.cursors.at(-1) ?? '0',
      query.pattern,
      query.kind ?? '',
      signal,
    )
      .then((data) => {
        if (signal.aborted) return;
        setCount(data.databases);
        receive({ query, page: { ...data, receivedAt: performance.now() } });
      })
      .catch((e: unknown) => {
        if (!signal.aborted) receive({ query, error: errorMessage(e) });
      });
    return () => controller.abort();
  }, [profile, query]);

  function switchDb(n: number) {
    if (Number.isInteger(n) && n >= 0 && n <= 65535 && n !== db) {
      setFilter('');
      setQuery({ db: n, pattern: '', cursors: [] });
      onDbChange(n);
    }
  }
  async function change(op: Change) {
    if (page && op.action !== 'clear' && op.action !== 'create') {
      const current = page.keys.find((row) => row.key === op.key);
      if (!current || remainingTtl(current.ttl_ms, performance.now() - page.receivedAt) === 0)
        throw new Error(t('kv.expired'));
    }
    setWorking(true);
    try {
      await mutate(target, op);
      toast.success(t('common.actionCompleted'));
      select(undefined);
      setQuery({ ...query, cursors: op.action === 'expire' ? cursors : [] });
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {count && count <= 256 ? (
          <NativeSelect
            disabled={working}
            aria-label={t('dbops.dbName')}
            wrapperClassName="w-28"
            value={String(db)}
            onChange={(e) => switchDb(Number(e.target.value))}
          >
            {Array.from({ length: count }, (_, n) => (
              <NativeSelectOption key={n} value={String(n)}>
                DB{n}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          <label className="flex items-center gap-1 text-sm font-medium">
            DB
            <Input
              type="number"
              className="w-24"
              key={db}
              defaultValue={db}
              min={0}
              max={Math.min(65535, (count ?? 65536) - 1)}
              disabled={working}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const field = e.currentTarget;
                if (field.checkValidity() && field.value !== '') switchDb(field.valueAsNumber);
                else field.value = String(db);
              }}
            />
          </label>
        )}
        <NativeSelect
          aria-label={t('kv.kind')}
          wrapperClassName="w-32"
          value={query.kind ?? ''}
          disabled={working}
          onChange={(e) => setQuery({ ...query, kind: e.target.value, cursors: [] })}
        >
          {['', 'string', 'hash', 'list', 'set', 'zset', 'stream'].map((kind) => (
            <NativeSelectOption value={kind} key={kind}>
              {kind || t('kv.kind')}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <form
          className="flex min-w-48 flex-1 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...query, pattern: filter, cursors: [] });
          }}
        >
          <Input
            type="search"
            aria-label={t('kv.search')}
            placeholder={t('kv.search')}
            value={filter}
            disabled={working}
            onChange={(e) => {
              setFilter(e.target.value);
              if (!e.target.value && pattern) setQuery({ ...query, pattern: '', cursors: [] });
            }}
          />
          <Button
            type="submit"
            variant="outline"
            size="icon"
            disabled={working}
            title={t('kv.find')}
            aria-label={t('kv.find')}
          >
            <MagnifyingGlass className="size-4" />
          </Button>
        </form>
        <Button
          variant="outline"
          size="icon"
          title={t('common.refresh')}
          aria-label={t('common.refresh')}
          disabled={working || loading}
          onClick={() => setQuery({ ...query, cursors: [] })}
        >
          <ArrowsClockwise className="size-4" />
        </Button>
        <Button disabled={!page || working} onClick={() => select({ action: 'create' })}>
          <Plus className="size-4" />
          {t('kv.create')}
        </Button>
        {page?.server_id &&
          page.total != null &&
          page.total > 0 &&
          !pattern &&
          !filter &&
          !query.kind && (
            <AsyncButton
              variant="outline"
              className="text-destructive"
              disabled={working}
              confirm={{
                title: t('kv.clear') + ' · ' + label,
                description: t('kv.clearWarning', { total: page.total, db }),
                confirmText: t('kv.clear'),
                destructive: true,
              }}
              onClick={() =>
                change({
                  action: 'clear',
                  total: page.total!,
                  confirmation: label,
                })
              }
            >
              {t('kv.clear')}
            </AsyncButton>
          )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 break-all font-mono">
          DB{db} {pattern && ' · ' + pattern}
        </span>
        {page && (
          <span>
            {page.total != null && t('kv.total', { n: page.total }) + ' · '}
            {t('kv.onPage', { n: page.keys.length })}
          </span>
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {!error && (
        <div className="max-h-[48dvh] overflow-auto rounded-md border [&_[data-slot=table-container]]:overflow-visible">
          <Table className="min-w-[40rem]">
            <TableHeader className="sticky top-0 z-10 bg-muted">
              <TableRow>
                <TableHead>{t('kv.key')}</TableHead>
                <TableHead>{t('kv.kind')}</TableHead>
                <TableHead className="text-right">TTL</TableHead>
                <TableHead className="text-right">{t('fs.size')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page?.keys.map((row) => {
                const remaining = remainingTtl(row.ttl_ms, elapsed);
                const name = row.key || '""';
                return (
                  <TableRow key={row.key}>
                    <TableCell className="max-w-64">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="min-w-0 cursor-pointer truncate text-left font-mono text-sm whitespace-pre text-primary hover:underline"
                          title={name}
                          disabled={working || remaining === 0}
                          onClick={() => select({ action: 'update', row })}
                        >
                          {name}
                        </button>
                        <CopyButton text={row.key} variant="ghost" size="icon-xs" />
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{row.kind}</Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Button
                        variant="link"
                        size="xs"
                        title={t('kv.expire')}
                        disabled={working || remaining === 0}
                        onClick={() =>
                          select({ action: 'expire', row: { ...row, ttl_ms: remaining } })
                        }
                      >
                        {ttlLabel(remaining, t)}
                      </Button>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.bytes == null ? '—' : formatBytes(row.bytes)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-0.5">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={working || remaining === 0}
                          onClick={() => select({ action: 'update', row })}
                        >
                          {t('common.edit')}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={working || remaining === 0}
                          onClick={() => select({ action: 'rename', row })}
                        >
                          {t('fs.rename')}
                        </Button>
                        <AsyncButton
                          size="icon-xs"
                          variant="ghost"
                          aria-label={t('kv.delete')}
                          title={t('kv.delete')}
                          disabled={working || remaining === 0}
                          confirm={{
                            title: t('kv.delete'),
                            description: label + ' · ' + JSON.stringify(row.key),
                            destructive: true,
                            confirmText: t('common.delete'),
                          }}
                          onClick={() => change({ action: 'delete', key: row.key, kind: row.kind })}
                        >
                          <Trash className="text-destructive" />
                        </AsyncButton>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!page?.keys.length && (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center text-muted-foreground">
                    <div role="status" className="flex items-center justify-center gap-2">
                      {loading ? (
                        <>
                          <Spinner />
                          {t('common.loading')}
                        </>
                      ) : page?.cursor !== '0' ? (
                        t('kv.more')
                      ) : (
                        t('common.empty')
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
      {!!page?.skipped && (
        <p className="text-xs text-muted-foreground">{t('kv.skipped', { n: page.skipped })}</p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={working || !cursors.length}
          onClick={() => setQuery({ ...query, cursors: cursors.slice(0, -1) })}
        >
          {t('common.previousPage')}
        </Button>
        <span className="min-w-7 text-center text-sm tabular-nums">{cursors.length + 1}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={working || !page || page.cursor === '0'}
          onClick={() => {
            if (page) setQuery({ ...query, cursors: [...cursors, page.cursor] });
          }}
        >
          {t('common.nextPage')}
        </Button>
      </div>
      <DialogPresence>
        {selection && (
          <KeyDialog
            target={target}
            selection={selection}
            remaining={pickedRow && remainingTtl(pickedRow.ttl_ms, elapsed)}
            disabled={working}
            change={change}
            close={() => select(undefined)}
          />
        )}
      </DialogPresence>
    </div>
  );
}
