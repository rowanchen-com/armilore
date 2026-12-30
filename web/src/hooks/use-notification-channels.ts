import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { channelUrl, type Channel } from '@/lib/notifications';

export function useChannels(enabled: boolean) {
  const [channels, setChannels] = useState<Channel[]>();
  const load = useCallback(
    async (read: PollFetcher) => {
      if (enabled) setChannels(await read<Channel[]>(channelUrl));
    },
    [enabled],
  );
  const poll = usePolling(load, { delayMs: 0, pollMs: 0 });
  return { channels, ...poll };
}
