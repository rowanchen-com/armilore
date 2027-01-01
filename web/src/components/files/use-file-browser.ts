import { readPanelCache, writePanelCache } from '@/lib/panel-cache';
import { usePageRefresh } from '@/hooks/use-page-refresh';
import { useI18n } from '@/hooks/use-i18n';
import { fileKind, preferReader } from './file-kind';
import {
  commitDirectory,
  newDirectoryTab,
  relocatedPath,
  relocateTabs,
  type PathChange,
  type DirectoryTabs,
  type DirectoryTab,
  type DirectoryView,
  type NavigationMode,
  type SwitchTab,
} from './directory-tabs';
import { type FileSort, useFileList } from './use-file-list';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import type { EditingFile, FileEntry, FileListResponse, FileMatch, PreviewPosition } from './types';

const HIDDEN_KEY = 'armilore_files_show_hidden';

function directoryFilter(path: string) {
  const saved = readPanelCache<unknown>('search', 'files.' + path);
  return typeof saved === 'string' ? saved : '';
}

export function useFileBrowser() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialPath = searchParams.get('path') || '';
  const homePath = useRef<string | undefined>(undefined);
  const [listing, setListing] = useState<FileListResponse>({ path: '', parent: '', entries: [] });
  const [filter, setFilterValue] = useState(() => directoryFilter(initialPath));
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === '1');
  const listView = useFileList(listing.entries, filter, showHidden, listing);
  const { resetDirectory, restoreDirectory, resetView, reconcileSelection, applySort } = listView;
  const [tabs, setTabs] = useState<DirectoryTabs>(() => ({
    active: 0,
    items: [
      newDirectoryTab(0, {
        filter,
        hidden: showHidden,
        sort: listView.sort,
        anchor: '',
        side: 'at',
      }),
    ],
  }));
  const nextTab = useRef(1);
  const browserRoot = useRef<HTMLDivElement>(null);
  const restorePosition = useRef(false);
  const history = tabs.items.find((tab) => tab.id === tabs.active)!;
  useLayoutEffect(() => {
    if (!restorePosition.current) return;
    restorePosition.current = false;
    const viewport = browserRoot.current?.closest('main');
    if (viewport) viewport.scrollTop = history.paths[history.index]?.scrollTop ?? 0;
  }, [history]);
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState('');
  const [failure, setFailure] = useState<{ path: string; message: string } | null>(null);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [editing, setEditing] = useState<EditingFile | null>(null);
  const requests = useRef<{
    list?: AbortController;
    debounce?: number;
    view: DirectoryView;
    read?: AbortController;
    path: string;
    navigating: boolean;
    refreshQueued?: () => void;
  }>({
    path: '',
    navigating: false,
    view: history.view,
  });

  const fetchListing = useCallback(
    (
      path: string,
      mode: NavigationMode = 'navigate',
      retain: string[] | null = [],
      requested?: DirectoryView,
      change?: SwitchTab,
    ) => {
      const active = requests.current;
      window.clearTimeout(active.debounce);
      active.debounce = undefined;
      active.list?.abort();
      const target = retain?.length === 1 ? retain[0].split(/[\\/]/).pop() : '';
      const view = requested ?? {
        ...active.view,
        filter:
          (mode === 'initial' || (mode === 'navigate' && !target))
            ? directoryFilter(path)
            : mode === 'refresh' &&
          (!target || target.toLowerCase().includes(active.view.filter.trim().toLowerCase()))
            ? active.view.filter
            : '',
        hidden: active.view.hidden || !!target?.startsWith('.'),
        anchor: target || (mode === 'refresh' ? active.view.anchor : ''),
      };
      if (mode !== 'refresh') {
        active.read?.abort();
      }
      const controller = new AbortController();
      active.list = controller;
      active.navigating = mode !== 'refresh';
      const { signal } = controller;
      const params = new URLSearchParams({
        path,
        locate: String(
          mode === 'initial' || (mode === 'navigate' && !change && !requested && !retain?.length),
        ),
        filter: view.filter,
        hidden: String(view.hidden),
        sort: view.sort.key,
        descending: String(view.sort.descending),
        anchor: view.anchor,
        side: view.side,
      });
      const url = '/files?' + params;
      const applyCommitted = (next: FileListResponse) => {
        if (!path && mode === 'initial') homePath.current = next.path;
        active.path = next.path;
        if (active.view.sort !== view.sort) applySort(view.sort, !change);
        if (!change && requested && view.hidden !== active.view.hidden) {
          localStorage.setItem(HIDDEN_KEY, view.hidden ? '1' : '0');
        }
        const committed: DirectoryView = {
          ...view,
          hidden: view.hidden || !!next.located?.split(/[\\/]/).at(-1)?.startsWith('.'),
          anchor: next.entries[0]?.name ?? '',
          side: 'at',
        };
        active.view = committed;
        setShowHidden(committed.hidden);
        setFilterValue(view.filter);
        setListing(next);
        setFailure(null);
        restorePosition.current = mode !== 'refresh';
        const top = restorePosition.current ? browserRoot.current?.closest('main')?.scrollTop : 0;
        setTabs((old) => commitDirectory(old, next.path, committed, mode, top ?? 0, change));
        const partial = !!next.start || !!next.more;
        if (change) restoreDirectory(change.target.selection, next.entries, partial);
        else if (retain === null) reconcileSelection(next.entries, partial, next.start ?? 0);
        else
          resetDirectory(
            mode === 'refresh',
            next.entries,
            next.located ? [next.located] : retain,
          );
        if (mode !== 'refresh') setReading('');
      };

      const cached = mode !== 'refresh' ? getCachedResponse<FileListResponse>(url) : undefined;
      const writer = cacheWriter(url, signal);
      if (cached) {
        applyCommitted(cached);
        active.navigating = false;
        setLoading(false);
        return apiRequest<FileListResponse>(url, { signal, silent: true })
          .then((fresh) => {
            if (signal.aborted) return;
            writer.save(fresh);
            active.path = fresh.path;
            setListing(fresh);
            const partial = !!fresh.start || !!fresh.more;
            reconcileSelection(fresh.entries, partial, fresh.start ?? 0);
          })
          .catch(() => {
            // Keep the cached listing visible on silent revalidation failure.
          })
          .finally(() => {
            writer.dispose();
            if (!signal.aborted) {
              active.list = undefined;
              const refreshQueued = active.refreshQueued;
              active.refreshQueued = undefined;
              refreshQueued?.();
            }
          });
      }

      return apiRequest<FileListResponse>(url, { signal, trackProgress: mode !== 'refresh' })
        .then((next) => {
          if (signal.aborted) return;
          writer.save(next);
          applyCommitted(next);
        })
        .catch((err: unknown) => {
          if (!signal.aborted) {
            setFilterValue(active.view.filter);
            setShowHidden(active.view.hidden);
            if (
              mode === 'initial' ||
              !active.path ||
              (mode === 'refresh' && retain !== null && !requested)
            ) {
              active.path = '';
              active.refreshQueued = undefined;
              setFailure({ path, message: errorMessage(err) });
            } else toast.error(errorMessage(err));
          }
        })
        .finally(() => {
          writer.dispose();
          if (!signal.aborted) {
            active.list = undefined;
            active.navigating = false;
            setLoading(false);
            const refreshQueued = active.refreshQueued;
            active.refreshQueued = undefined;
            refreshQueued?.();
          }
        });
    },
    [resetDirectory, restoreDirectory, reconcileSelection, applySort],
  );
  useLayoutEffect(() => {
    const active = requests.current;
    if (active.path && initialPath === active.path && !active.navigating) return;
    // A route change can arrive while an earlier listing or filter is still pending.
    active.navigating = true;
    active.list?.abort();
    active.read?.abort();
    window.clearTimeout(active.debounce);
    active.debounce = undefined;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      setLoading(true);
      setReading('');
      void fetchListing(initialPath, 'initial');
    });
    return () => {
      current = false;
    };
  }, [initialPath, fetchListing]);
  useEffect(() => {
    const active = requests.current;
    return () => {
      active.list?.abort();
      active.read?.abort();
      window.clearTimeout(active.debounce);
      active.debounce = undefined;
      active.path = '';
      active.refreshQueued = undefined;
    };
  }, []);

  // Only reflect committed navigation. In-page back/forward remains per-tab.
  const reflectPath = useEffectEvent((path: string) => {
    if (!path || initialPath === path || requests.current.navigating || failure) return;
    const next = new URLSearchParams(searchParams);
    next.set('path', path);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  });
  useEffect(() => {
    reflectPath(listing.path);
  }, [listing]);
  function load(path: string, mode: NavigationMode = 'navigate', retain: string[] = []) {
    const active = requests.current;
    if (mode === 'refresh' && (active.navigating || path !== active.path)) return Promise.resolve();
    setLoading(true);
    if (mode !== 'refresh') setReading('');
    const previous = typeof mode === 'number' ? history.paths[mode] : undefined;
    const requested = previous
      ? { ...active.view, filter: previous.filter, anchor: previous.anchor }
      : undefined;
    const up = mode === 'navigate' && !retain.length && path && path === listing.parent;
    return fetchListing(path, mode, up ? [listing.path] : retain, requested);
  }

  function switchTab(target: DirectoryTab, path: string, closeCurrent = false) {
    if (!path || target.id === tabs.active) return;
    setLoading(true);
    setReading('');
    return fetchListing(path, 'navigate', [], target.view, {
      target,
      closeCurrent,
      selection: listView.selectedEntries,
    });
  }
  function openTab(path = listing.path) {
    const view = path === listing.path ? history.view : { ...history.view, filter: '', anchor: '' };
    return switchTab(newDirectoryTab(nextTab.current++, view), path);
  }
  function closeTab(id: number) {
    if (tabs.items.length <= 1) return;
    if (id !== tabs.active) {
      setTabs((old) => ({ ...old, items: old.items.filter((tab) => tab.id !== id) }));
      return;
    }
    const index = tabs.items.findIndex((tab) => tab.id === id);
    const target = tabs.items[index + 1] ?? tabs.items[index - 1];
    return switchTab(target, target.paths[target.index].path, true);
  }

  function pathsChanged(changes: PathChange[]) {
    if (!changes.length) return;
    setTabs((old) => relocateTabs(old, changes));
    const active = requests.current;
    const next = relocatedPath(active.path, changes);
    if (next && next !== active.path && !active.navigating) {
      setLoading(true);
      void fetchListing(next, 'navigate', [], active.view);
    }
  }

  function refresh() {
    if (failure) return load(failure.path, 'initial');
    return listing.path ? load(listing.path, 'refresh') : load(initialPath, 'initial');
  }
  usePageRefresh(refresh);

  function refreshBackground() {
    const active = requests.current;
    const path = listing.path;
    if (!path || path !== active.path) return;
    // Never cancel a manual refresh or a slow listing. One trailing refresh
    // covers any number of uploads completed while the request was in flight.
    if (active.list || active.debounce !== undefined) {
      active.refreshQueued = refreshBackground;
      return;
    }
    void fetchListing(path, 'refresh', null);
  }

  function cancelRead() {
    requests.current.read?.abort();
    setReading('');
  }
  async function openEntry(entry: FileEntry, match?: FileMatch) {
    if (entry.is_dir) return load(entry.path);
    if (!match && (fileKind(entry) !== 'text' || preferReader(entry))) {
      cancelRead();
      setPreview(entry);
      return;
    }
    return editEntry(entry, match);
  }

  async function editEntry(entry: FileEntry, match?: FileMatch, previewAt?: PreviewPosition) {
    const active = requests.current;
    if (active.navigating || active.path !== listing.path) return;
    active.read?.abort();
    const controller = new AbortController();
    active.read = controller;
    setReading(entry.path);
    const { signal } = controller;
    try {
      const params = new URLSearchParams({ path: entry.path });
      if (previewAt) {
        params.set('at', String(previewAt.at));
        params.set('revision', previewAt.revision);
      }
      const file = await apiRequest<EditingFile>('/files/read?' + params, {
        signal,
        cache: 'no-store',
      });
      if (signal.aborted) return;
      if (match && match.revision !== file.revision) {
        toast.error(t('fs.searchChanged'));
        return;
      }
      setPreview(null);
      const range = previewAt?.highlight;
      setEditing({
        ...file,
        match: range
          ? {
              from: file.cursor + range.from,
              to: file.cursor + range.to,
              revision: file.revision,
            }
          : match,
      });
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof ApiRequestError && err.status === 409 && previewAt) {
        toast.error(t('fs.previewChanged'));
      } else if (
        err instanceof ApiRequestError &&
        err.message === 'text editing limit exceeded' &&
        !match
      ) {
        if (previewAt) toast.error(t('fs.previewChanged'));
        else setPreview(entry);
      } else if (err instanceof ApiRequestError && err.message === 'invalid text file') {
        toast.error(t('fs.invalidText'));
      } else toast.error(errorMessage(err));
    } finally {
      if (active.read === controller) {
        active.read = undefined;
        setReading('');
      }
    }
  }
  function updateView(change: Partial<DirectoryView>, reset = false, delay = false) {
    const active = requests.current;
    if (!active.path || active.navigating) return;
    const view = { ...active.view, filter, hidden: showHidden, anchor: '', ...change };
    setLoading(true);
    if (reset) resetView();
    const update = () => void fetchListing(active.path, 'refresh', reset ? [] : null, view);
    if (!delay) return update();
    window.clearTimeout(active.debounce);
    active.list?.abort();
    active.debounce = window.setTimeout(update, 200);
  }
  function toggleHidden(visible: boolean) {
    if (requests.current.navigating || !requests.current.path) return;
    setShowHidden(visible);
    updateView({ hidden: visible }, true);
  }
  function setFilter(value: string) {
    if (requests.current.navigating || !requests.current.path) return;
    setFilterValue(value);
    writePanelCache('search', 'files.' + listing.path, value);
    if (listing.path === homePath.current) writePanelCache('search', 'files.', value);
    updateView({ filter: value }, true, true);
  }
  const first = listing.entries[0],
    last = listing.entries.at(-1);
  return {
    browserRoot,
    directory: failure ? '' : listing.path,
    previousDirectory: failure && listing.path !== failure.path ? listing.path : '',
    tabs: {
      active: tabs.active,
      items: tabs.items.map((tab) => ({
        id: tab.id,
        path: tab.paths[tab.index]?.path ?? '',
        select: () => switchTab(tab, tab.paths[tab.index]?.path),
      })),
      open: openTab,
      close: closeTab,
    },
    pathsChanged,
    parent: listing.parent,
    supportsChmod: listing.supports_chmod,
    archiveFormats: listing.archive_formats ?? [],
    uploadChunkBytes: listing.upload_chunk_bytes,
    pendingUploads: listing.pending_uploads ?? [],
    listView: {
      ...listView,
      changeSort: (key: FileSort) => updateView({ sort: listView.nextSort(key) }),
      previous:
        listing.start && first
          ? () => updateView({ anchor: first.name, side: 'before' })
          : undefined,
      next:
        listing.more && last ? () => updateView({ anchor: last.name, side: 'after' }) : undefined,
    },
    filter,
    setFilter,
    showHidden,
    toggleHidden,
    loading,
    reading,
    failure,
    back:
      history.index > 0
        ? () => load(history.paths[history.index - 1].path, history.index - 1)
        : undefined,
    forward:
      history.index + 1 < history.paths.length
        ? () => load(history.paths[history.index + 1].path, history.index + 1)
        : undefined,
    load,
    refresh,
    refreshBackground,
    refreshSelected: (paths: string[]) => load(listing.path, 'refresh', paths),
    openEntry,
    editEntry,
    cancelRead,
    preview,
    setPreview,
    editing,
    closeEditor: () => setEditing(null),
  };
}
