import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import type { FileEntry } from './types';

export type FileSort = 'name' | 'modified' | 'size' | 'mode';
export type MeasuredSize = {
  bytes: number;
  truncated: boolean;
  files: number;
  dirs: number;
  allocated?: number;
  skipped: number;
};
const PAGE_SIZE = 100;
const BATCH_LIMIT = 200;
const sortKey = 'armilore_files_sort';

function unchangedEntries<T extends FileEntry>(selected: T[], rows: T[], partial: boolean) {
  if (!selected.length) return selected;
  const byPath = new Map(rows.map((entry) => [entry.path, entry]));
  return selected.filter((item) => {
    const fresh = byPath.get(item.path);
    return fresh ? fresh.revision === item.revision : partial;
  });
}

function savedSort() {
  const [column, order] = (localStorage.getItem(sortKey) || '').split(':');
  const key: FileSort =
    column === 'modified' || column === 'size' || column === 'mode' ? column : 'name';
  return { key, descending: order === 'desc' };
}

export function useFileList<T extends FileEntry>(
  entries: T[],
  filter: string,
  showHidden: boolean,
  page?: { start?: number; total?: number },
) {
  const { t, locale } = useI18n();
  const [sort, setSort] = useState(savedSort);
  const [offset, setOffset] = useState<number | string>(0);
  const [selectedEntries, setSelected] = useState<T[]>([]);
  const anchor = useRef<{
    path: string;
    start: number;
    rows: T[];
    adjacent?: { start: number; rows: T[] };
  } | null>(null);
  // A fresh listing invalidates pending requests as well as completed measurements.
  const [sizeEpoch, setSizeEpoch] = useState(0);
  const [sizes, setSizes] = useState<Map<string, (MeasuredSize & { modified: number }) | null>>(
    () => new Map(),
  );
  const selected = selectedEntries.map((entry) => entry.path);
  const paged = !!page;
  const measure = useCallback(
    (
      { path, modified }: Pick<FileEntry, 'path' | 'modified'>,
      size: MeasuredSize | null,
      explicit = false,
    ) => {
      // A late quick calculation must not replace a completed full scan.
      setSizes((old) =>
        !explicit && old.has(path) ? old : new Map(old).set(path, size && { ...size, modified }),
      );
    },
    [],
  );
  const collator = useMemo(
    () => new Intl.Collator(locale, { numeric: true, sensitivity: 'base' }),
    [locale],
  );
  const query = filter.trim().toLowerCase();
  // Size results must not continuously re-sort a directory being browsed by name.
  const orderSizes = sort.key === 'size' ? sizes : null;
  const rows = useMemo(() => {
    if (paged) return entries;
    const filtered = entries.filter(
      (row) => (showHidden || !row.name.startsWith('.')) && row.name.toLowerCase().includes(query),
    );
    const value = (row: FileEntry) => {
      switch (sort.key) {
        case 'size':
          return row.is_dir ? orderSizes?.get(row.path)?.bytes : row.size;
        case 'modified':
          return row.modified;
        case 'mode':
          return row.mode ? parseInt(row.mode, 8) : 0;
        case 'name':
          return 0;
      }
    };
    return filtered.sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      const av = value(a),
        bv = value(b);
      if ((av == null) !== (bv == null)) return av == null ? 1 : -1;
      const diff = (av ?? 0) - (bv ?? 0) || collator.compare(a.name, b.name);
      return sort.descending ? -diff : diff;
    });
  }, [paged, entries, query, showHidden, sort, collator, orderSizes]);

  const lastOffset = Math.max(0, Math.floor((rows.length - 1) / PAGE_SIZE) * PAGE_SIZE);
  // Search can reveal a target past the first page. Keep following it
  // while visible folder sizes arrive and the size sort settles.
  const reveal =
    typeof offset === 'string' && selected.length === 1 && selected[0] === offset ? offset : '';
  const start =
    page?.start ??
    (typeof offset === 'number'
      ? Math.min(lastOffset, offset)
      : Math.floor(
          Math.max(
            0,
            rows.findIndex((row) => row.path === offset),
          ) / PAGE_SIZE,
        ) * PAGE_SIZE);
  const visible = paged ? rows : rows.slice(start, start + PAGE_SIZE);
  const selection = new Set(selected);

  const applySort = useCallback(({ key, descending }: typeof sort, persist = true) => {
    setSort({ key, descending });
    if (persist) localStorage.setItem(sortKey, key + ':' + (descending ? 'desc' : 'asc'));
    setOffset(0);
    anchor.current = null;
  }, []);
  function nextSort(key: FileSort) {
    return {
      key,
      descending: sort.key === key ? !sort.descending : key === 'size' || key === 'modified',
    };
  }
  function changeSort(key: FileSort) {
    applySort(nextSort(key));
  }
  const clear = useCallback(() => {
    anchor.current = null;
    setOffset((position) => (typeof position === 'string' ? start : position));
    setSelected([]);
  }, [start]);
  // Keep selections made after submission, including another version of
  // an entry with the same path.
  const deselect = useCallback((submitted: T[]) => {
    const entries = new Set(submitted);
    setSelected((current) => current.filter((row) => !entries.has(row)));
  }, []);
  const resetView = useCallback(() => {
    setOffset(0);
    clear();
  }, [clear]);
  const resetDirectory = useCallback((refresh: boolean, rows: T[] = [], retain: string[] = []) => {
    if (!refresh || retain.length === 1) setOffset(retain.length === 1 ? retain[0] : 0);
    anchor.current = null;
    setSelected((current) => {
      const byPath = new Map(rows.map((row) => [row.path, row]));
      if (refresh && retain.length) {
        for (const entry of current) {
          const fresh = byPath.get(entry.path);
          if (!fresh) byPath.set(entry.path, entry);
          else if (fresh.revision !== entry.revision) byPath.delete(entry.path);
        }
      }
      return retain.flatMap((path) => byPath.get(path) ?? []);
    });
    setSizes(new Map());
    setSizeEpoch((epoch) => epoch + 1);
  }, []);
  const restoreDirectory = useCallback((previous: T[], rows: T[], partial: boolean) => {
    anchor.current = null;
    setOffset(0);
    setSelected(unchangedEntries(previous, rows, partial));
    setSizes(new Map());
    setSizeEpoch((epoch) => epoch + 1);
  }, []);
  // Apply background changes to the latest selection, including clicks made in flight.
  const reconcileSelection = useCallback((next: T[], partial: boolean, start: number) => {
    const from = anchor.current;
    if (from && from.start === start) {
      const before = from.rows.find((item) => item.path === from.path);
      const after = next.find((item) => item.path === from.path);
      if (!after || after.revision !== before?.revision) anchor.current = null;
      else from.rows = next;
    } else if (
      from &&
      (from.start + from.rows.length === start || start + next.length === from.start)
    ) {
      from.adjacent = { start, rows: next };
    }
    setSizes((old) => {
      if (!old.size) return old;
      const keep: typeof old = new Map();
      for (const row of next) {
        const value = old.get(row.path);
        if (row.is_dir && value?.modified === row.modified) keep.set(row.path, value);
      }
      return keep;
    });
    setSelected((current) => unchangedEntries(current, next, partial));
  }, []);
  function updateSelection(next: Set<string>, rangeRows = rows) {
    if (next.size > BATCH_LIMIT) {
      toast.error(t('fs.selectionLimit', { count: BATCH_LIMIT }));
      return;
    }
    if (typeof offset === 'string') setOffset(start);
    const byPath = new Map([...selectedEntries, ...rangeRows].map((entry) => [entry.path, entry]));
    setSelected(Array.from(next, (path) => byPath.get(path)!));
  }
  function select(path: string, range = false, additive = false) {
    const from = range && anchor.current;
    let rangeRows = rows;
    // A 200-item range may span the end, middle and start of three pages.
    if (from && paged && from.start !== start) {
      if (from.start + from.rows.length === start) rangeRows = [...from.rows, ...rows];
      else if (start + rows.length === from.start) rangeRows = [...rows, ...from.rows];
      else if (
        from.adjacent &&
        from.start + from.rows.length === from.adjacent.start &&
        from.adjacent.start + from.adjacent.rows.length === start
      )
        rangeRows = [...from.rows, ...from.adjacent.rows, ...rows];
      else if (
        from.adjacent &&
        start + rows.length === from.adjacent.start &&
        from.adjacent.start + from.adjacent.rows.length === from.start
      )
        rangeRows = [...rows, ...from.adjacent.rows, ...from.rows];
      else {
        toast.error(t('fs.selectionLimit', { count: BATCH_LIMIT }));
        return;
      }
    }
    const index = rangeRows.findIndex((row) => row.path === path);
    const base = from ? rangeRows.findIndex((row) => row.path === from.path) : -1;
    const next = new Set(additive ? selected : []);
    if (base !== -1 && index !== -1) {
      for (const row of rangeRows.slice(Math.min(index, base), Math.max(index, base) + 1))
        next.add(row.path);
    } else {
      anchor.current = { path, start, rows: paged ? rows : [] };
      if (additive && next.has(path)) next.delete(path);
      else next.add(path);
    }
    updateSelection(next, rangeRows);
  }
  const checked = visible.filter((row) => selection.has(row.path)).length;
  function selectPage(select: boolean) {
    const next = new Set(selected);
    for (const row of visible)
      if (select) next.add(row.path);
      else next.delete(row.path);
    anchor.current = null;
    updateSelection(next);
  }
  return {
    visible,
    selectedEntries,
    selection,
    select,
    selectPage,
    checked,
    reveal,
    clear,
    deselect,
    resetView,
    resetDirectory,
    restoreDirectory,
    reconcileSelection,
    sizes,
    sizeEpoch,
    measure,
    sort,
    changeSort,
    start,
    nextSort,
    applySort,
    total: page?.total ?? rows.length,
    previous: start > 0 ? () => setOffset(start - PAGE_SIZE) : undefined,
    next: start < lastOffset ? () => setOffset(start + PAGE_SIZE) : undefined,
  };
}
