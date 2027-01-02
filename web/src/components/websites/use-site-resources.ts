import { useCallback, useState } from 'react';
import { type PollFetcher, usePolling } from '@/hooks/use-polling';
import type { Website } from './types';

interface Resources {
  revision: number;
  plans: { id: number; name: string; enabled: boolean }[];
}
export function useSiteResources(site: Website, active = true) {
  const [value, setValue] = useState<Resources>();
  const read = useCallback(
    async (fetch: PollFetcher) => {
      if (active) setValue(await fetch<Resources>('/websites/' + site.id + '/resources'));
    },
    [active, site.id],
  );
  const { loadError, refresh } = usePolling(read, { pollMs: 0, delayMs: 0, trackProgress: false });
  return { value, loadError, refresh };
}
