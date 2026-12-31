import { getCachedResponse } from '@/lib/query-cache';
import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

export interface FirewallTabProps {
  backend: string;
  disabled: boolean;
  revision: number;
  change: (work: () => Promise<void>) => Promise<void>;
}

// A refresh reloads the visible tab without remounting its form or losing a draft.
export function useFirewallTab<T>(path: string, revision: number) {
  const [response, setResponse] = useState<{ path: string; data: T }>();
  const run = useCallback(
    async (read: PollFetcher) => {
      setResponse({ path, data: await read<T>(path) });
    },
    [path],
  );
  const { loading, loadError, refresh } = usePolling(run, {
    pollMs: 0,
    delayMs: 0,
    timeoutMs: 25000,
    refreshKey: revision,
  });
  const data = response?.path === path ? response.data : getCachedResponse<T>(path);
  return { data, loading: loading && data === undefined, refreshing: loading, loadError, refresh };
}
