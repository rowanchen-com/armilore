import { useCallback, useEffect, useRef, useState } from 'react';

import { apiRequest, errorMessage } from '@/lib/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import { usePageRefresh } from './use-page-refresh';

// Pass null for one-use deltas that cannot hydrate a full view.
export type PollFetcher = <T>(path: string, cacheKey?: string | null) => Promise<T>;

export function usePolling(
  run: (
    read: PollFetcher,
    signal: AbortSignal,
    background: boolean,
    trigger: 'load' | 'poll',
  ) => Promise<void>,
  options: {
    pollMs: number;
    paused?: boolean;
    delayMs?: number;
    timeoutMs?: number;
    refreshKey?: number;
    /** Only primary page data should opt in. Dialogs and nested controls stay local. */
    trackProgress?: boolean;
  },
) {
  const activeRequest = useRef<AbortController | null>(null);
  const poll = useRef<AbortController | null>(null);
  const pendingRefresh = useRef<'local' | 'page' | null>(null);
  const lastRefreshKey = useRef(options.refreshKey);
  // The first request runs immediately; mark pending so empty states don't flash before data arrives.
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ run: typeof run; message: string }>();
  const [refreshTick, setRefreshTick] = useState(0);

  const execute = useCallback(
    async ({
      silent = false,
      allowCache = false,
      polling = false,
      trackProgress = false,
    } = {}): Promise<boolean> => {
      if (silent && activeRequest.current) return false;
      activeRequest.current?.abort();
      const controller = new AbortController();
      activeRequest.current = controller;
      if (silent) poll.current = controller;
      const signal = options.timeoutMs
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeoutMs)])
        : controller.signal;
      let servedFromCache = false;
      const read: PollFetcher = async <T>(path: string, cacheKey: string | null = path) => {
        if (allowCache && cacheKey !== null) {
          const cached = getCachedResponse<T>(cacheKey);
          if (cached !== undefined) {
            servedFromCache = true;
            return cached;
          }
        }
        const writer = cacheKey === null ? null : cacheWriter(cacheKey, signal);
        try {
          const data = await apiRequest<T>(path, { method: 'GET', silent, trackProgress, signal });
          signal.throwIfAborted();
          writer?.save(data);
          return data;
        } finally {
          writer?.dispose();
        }
      };
      try {
        await run(read, signal, silent, polling ? 'poll' : 'load');
        if (!controller.signal.aborted) setFailure(undefined);
      } catch (err) {
        if (!controller.signal.aborted) setFailure({ run, message: errorMessage(err) });
      } finally {
        if (activeRequest.current === controller) activeRequest.current = null;
        if (poll.current === controller) poll.current = null;
      }
      return servedFromCache;
    },
    [run, options.timeoutMs],
  );

  useEffect(() => {
    let active = true;
    const delay = options.delayMs ?? 0;
    // Only the header initiates a full-page refresh. Editor callbacks sync locally.
    const refresh = pendingRefresh.current;
    const sync = refresh !== null || lastRefreshKey.current !== options.refreshKey;
    lastRefreshKey.current = options.refreshKey;
    pendingRefresh.current = null;

    const start = async () => {
      if (!active) return;
      setLoading(true);
      let hitCache = false;
      try {
        hitCache = await execute({
          allowCache: !sync,
          trackProgress: (!sync || refresh === 'page') && options.trackProgress,
        });
      } finally {
        if (active) setLoading(false);
      }
      // If we painted instantly from cache, silently revalidate fresh data from server right away.
      if (active && hitCache) {
        void execute({ silent: true });
      }
    };

    if (delay <= 0) {
      void start();
      return () => {
        active = false;
        activeRequest.current?.abort();
        activeRequest.current = null;
      };
    }

    const timer = window.setTimeout(() => {
      void start();
    }, delay);
    return () => {
      active = false;
      window.clearTimeout(timer);
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [execute, refreshTick, options.delayMs, options.refreshKey, options.trackProgress]);

  useEffect(() => {
    if (options.pollMs <= 0 || options.paused) return;
    const pollVisible = () => {
      if (document.hidden) poll.current?.abort();
      else void execute({ silent: true, polling: true });
    };
    const id = window.setInterval(pollVisible, options.pollMs);
    document.addEventListener('visibilitychange', pollVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', pollVisible);
      poll.current?.abort();
    };
  }, [options.pollMs, options.paused, execute]);

  const refresh = useCallback(() => {
    pendingRefresh.current = 'local';
    setRefreshTick((n) => n + 1);
  }, []);
  usePageRefresh(() => {
    if (options.paused) return;
    pendingRefresh.current = 'page';
    setRefreshTick((n) => n + 1);
  });
  // Imperative refreshes bypass the cache and supersede stale in-flight reads.
  // Keep a full fetch and session handling even when the UI stays quiet.
  const refreshSilent = useCallback(() => execute().then(() => undefined), [execute]);
  const refreshNow = useCallback(
    () => execute({ trackProgress: options.trackProgress }).then(() => undefined),
    [execute, options.trackProgress],
  );

  // Never display a previous resource's error while the next request is debounced.
  return {
    loading,
    loadError: failure?.run === run ? failure.message : '',
    refresh,
    refreshNow,
    refreshSilent,
  };
}
