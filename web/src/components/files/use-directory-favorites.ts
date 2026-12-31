import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';

import { getCachedResponse } from '@/lib/query-cache';

export type Favorite = { id: number; label: string; path: string };
const endpoint = '/files/favorites';

export function useDirectoryFavorites() {
  const [items, setItems] = useState<Favorite[]>(
    () => getCachedResponse<Favorite[]>(endpoint) ?? [],
  );
  const load = useCallback(async (read: PollFetcher) => {
    setItems(await read<Favorite[]>(endpoint));
  }, []);
  const { refresh, loading, loadError } = usePolling(load, { delayMs: 0, pollMs: 0 });
  async function save(path: string, label = '') {
    await api.post(endpoint, { path, label });
    refresh();
  }
  async function remove(favorite: Favorite) {
    await api.delete(endpoint + '/' + favorite.id);
    refresh();
  }
  return { items, save, remove, refresh, loading, loadError };
}
