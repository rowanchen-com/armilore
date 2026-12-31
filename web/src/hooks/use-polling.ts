import { useCallback, useEffect, useRef, useState } from 'react';

import { apiRequest, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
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
  },
) {
  const activeRequest = useRef<AbortController | null>(null);
  const poll = useRef<AbortController | null>(null);
  const bypassCacheRef = useRef(false);
  const lastRefreshKey = useRef(options.refreshKey);
  // The first request runs immediately; mark pending so empty states don't flash before data arrives.
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ run: typeof run; message: string }>();
  const [refreshTick, setRefreshTick] = useState(0);

  const execute = useCallback(
    async (
      silent: boolean,
      allowCache = false,
      trigger: 'load' | 'poll' = 'load',
    ): Promise<boolean> => {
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
        const data = await apiRequest<T>(path, {
          method: 'GET',
          silent,
          signal,
        });
        signal.throwIfAborted();
        if (cacheKey !== null) setCachedResponse(cacheKey, data);
        return data;
      };
      try {
        await run(read, signal, silent, trigger);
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
    const useCache = !bypassCacheRef.current && lastRefreshKey.current === options.refreshKey;
    lastRefreshKey.current = options.refreshKey;
    bypassCacheRef.current = false;

    const start = async () => {
      if (!active) return;
      setLoading(true);
      let hitCache = false;
      try {
        hitCache = await execute(false, useCache);
      } finally {
        if (active) setLoading(false);
      }
      // If we painted instantly from cache, silently revalidate fresh data from server right away.
      if (active && hitCache) {
        void execute(true, false);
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
  }, [execute, refreshTick, options.delayMs, options.refreshKey]);

  useEffect(() => {
    if (options.pollMs <= 0 || options.paused) return;
    const pollVisible = () => {
      if (document.hidden) poll.current?.abort();
      else void execute(true, false, 'poll');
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
    bypassCacheRef.current = true;
    setRefreshTick((n) => n + 1);
  }, []);
  usePageRefresh(() => {
    if (!options.paused) refresh();
  });
  const refreshNow = useCallback(() => {
    bypassCacheRef.current = true;
    return execute(false, false).then(() => undefined);
  }, [execute]);

  // Never display a previous resource's error while the next request is debounced.
  return { loading, loadError: failure?.run === run ? failure.message : '', refresh, refreshNow };
}
