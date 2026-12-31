import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { getCachedResponse } from '@/lib/query-cache';

export function useSiteDirectories(parentId: number | undefined, directory: string) {
  const path = parentId ? '/websites/' + parentId + '/directories' : '';
  const [entries, setEntries] = useState<{ id: number; names: string[] }>();
  const load = useCallback(
    async (read: PollFetcher) => {
      if (parentId)
        setEntries({
          id: parentId,
          names: await read<string[]>(path),
        });
    },
    [parentId, path],
  );
  const { loading, loadError, refresh } = usePolling(load, {
    trackProgress: false,
    pollMs: 0,
  });
  const names =
    entries?.id === parentId
      ? entries?.names
      : path
        ? getCachedResponse<string[]>(path)
        : undefined;
  const unavailable = !!directory && !!names && !names.includes(directory) && !loadError;
  return {
    loading: loading || (!names && !!parentId && !loadError),
    loadError,
    refresh,
    names: names ?? [],
    unavailable,
  };
}
