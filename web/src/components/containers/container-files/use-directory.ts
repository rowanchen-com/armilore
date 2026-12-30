import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useFileList } from '@/components/files/use-file-list';
import { errorMessage } from '@/lib/api';
import type { containerFiles, ContainerEntry } from '@/lib/docker/files';

export type Client = ReturnType<typeof containerFiles>;
type Listing = Awaited<ReturnType<Client['list']>>;
type Request = { path: string; before: string[]; after: string[]; refresh?: boolean };
type Snapshot = { request: Request; listing: Listing };

export function useDirectory(client: Client) {
  const [request, setRequest] = useState<Request>({ path: '', before: [], after: [] });
  const [measuring, setMeasuring] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<Snapshot>();
  const [failure, setFailure] = useState<{ request: Request; message: string }>();
  const [query, setQuery] = useState('');
  const [hidden, setHidden] = useState(false);
  const sizeRequests = useRef(new Map<string, AbortController>());
  const entries = useMemo(
    () =>
      current?.listing.entries.map((entry) => ({ ...entry, is_dir: entry.kind === 'dir' })) ?? [],
    [current],
  );
  const rows = useFileList(entries, query, hidden);
  const { resetDirectory, resetView, measure } = rows;
  const path = current?.listing.path ?? '/';
  const before = current?.request.before ?? [];
  const after = current?.request.after ?? [];
  const error = failure?.request === request ? failure.message : '';
  const loading = !error && current?.request !== request;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const sizes = sizeRequests.current;
    client
      .list(request.path, signal)
      .then((listing) => {
        if (signal.aborted) return;
        if (!request.refresh) setQuery('');
        resetDirectory(!!request.refresh);
        setFailure(undefined);
        setMeasuring(new Set());
        setCurrent({ request, listing });
      })
      .catch((reason: unknown) => {
        if (!signal.aborted) {
          setMeasuring(new Set());
          setFailure({ request, message: errorMessage(reason) });
        }
      });
    return () => {
      controller.abort();
      for (const size of sizes.values()) size.abort();
      sizes.clear();
    };
  }, [client, request, resetDirectory]);

  function refresh() {
    setRequest({ path: current ? path : '', before, after, refresh: true });
  }
  function load(next: string) {
    if (next.startsWith('/')) next = next.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    if (!next || (next === path && current)) {
      refresh();
      return;
    }
    setRequest({ path: next, before: current ? [...before.slice(-79), path] : [], after: [] });
  }
  async function calculate(entry: ContainerEntry) {
    const active = sizeRequests.current;
    if (active.has(entry.path)) return;
    const controller = new AbortController();
    active.set(entry.path, controller);
    measure(entry, null, true);
    try {
      const bytes = await client.size(entry, controller.signal);
      if (!controller.signal.aborted)
        measure(entry, { bytes, dirs: 0, files: 0, truncated: false, skipped: 0 }, true);
    } catch (reason) {
      if (!controller.signal.aborted) toast.error(errorMessage(reason));
    } finally {
      if (!controller.signal.aborted) {
        active.delete(entry.path);
        // A failed measurement must also clear its in-flight indicator.
        setMeasuring(new Set(active.keys()));
      }
    }
  }
  return {
    listing: current?.listing,
    path,
    parent: path === '/' ? '' : path.slice(0, path.lastIndexOf('/')) || '/',
    refresh,
    load,
    back: before.length
      ? () =>
          setRequest({
            path: before[before.length - 1],
            before: before.slice(0, -1),
            after: [path, ...after],
          })
      : undefined,
    forward: after.length
      ? () => setRequest({ path: after[0], before: [...before, path], after: after.slice(1) })
      : undefined,
    retry: () => setRequest({ ...request }),
    error,
    loading,
    query,
    hidden,
    rows,
    filter(value: string) {
      setQuery(value);
      resetView();
    },
    showHidden(value: boolean) {
      setHidden(value);
      resetView();
    },
    measuring,
    calculate(entry: ContainerEntry) {
      void calculate(entry);
      setMeasuring(new Set(sizeRequests.current.keys()));
    },
  };
}

export type Directory = ReturnType<typeof useDirectory>;
