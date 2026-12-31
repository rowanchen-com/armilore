import { useCallback, useEffect, useRef, useState } from 'react';

import { apiRequest, errorMessage } from '@/lib/api';
import { usePageRefresh } from './use-page-refresh';

export type PollFetcher = <T>(path: string) => Promise<T>;

export function usePolling(
  run: (read: PollFetcher, signal: AbortSignal, background: boolean) => Promise<void>,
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
  // The first request is scheduled below. Mark it as pending immediately so
  // consumers render a loading state instead of a misleading empty state.
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ run: typeof run; message: string }>();
  const [refreshTick, setRefreshTick] = useState(0);

  const execute = useCallback(
    async (silent: boolean) => {
      if (silent && activeRequest.current) return;
      activeRequest.current?.abort();
      const controller = new AbortController();
      activeRequest.current = controller;
      if (silent) poll.current = controller;
      const signal = options.timeoutMs
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeoutMs)])
        : controller.signal;
      const read: PollFetcher = async <T>(path: string) => {
        const data = await apiRequest<T>(path, {
          method: 'GET',
          silent,
          signal,
        });
        signal.throwIfAborted();
        return data;
      };
      try {
        await run(read, signal, silent);
        if (!controller.signal.aborted) setFailure(undefined);
      } catch (err) {
        if (!controller.signal.aborted) setFailure({ run, message: errorMessage(err) });
      } finally {
        if (activeRequest.current === controller) activeRequest.current = null;
        if (poll.current === controller) poll.current = null;
      }
    },
    [run, options.timeoutMs],
  );

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      if (!active) return;
      setLoading(true);
      try {
        await execute(false);
      } finally {
        if (active) setLoading(false);
      }
    }, options.delayMs ?? 150);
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
      else void execute(true);
    };
    const id = window.setInterval(pollVisible, options.pollMs);
    document.addEventListener('visibilitychange', pollVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', pollVisible);
      poll.current?.abort();
    };
  }, [options.pollMs, options.paused, execute]);

  const refresh = useCallback(() => setRefreshTick((n) => n + 1), []);
  usePageRefresh(() => {
    if (!options.paused) refresh();
  });
  const refreshNow = useCallback(() => execute(false), [execute]);

  // Never display a previous resource's error while the next request is debounced.
  return { loading, loadError: failure?.run === run ? failure.message : '', refresh, refreshNow };
}
