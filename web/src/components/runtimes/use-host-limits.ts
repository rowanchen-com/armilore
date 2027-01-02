import { useCallback, useState } from 'react';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { HostLimits } from '@/lib/apps/types';

// The catalog reuses its resource snapshot during background refreshes.
// Refresh listeners while a runtime drawer is open, including ports opened
// outside the panel. Keep the last snapshot visible during a refresh.
export function useHostLimits(cached: HostLimits | null, enabled: boolean, runtime?: string) {
  const [snapshot, setSnapshot] = useState<HostLimits>();
  const status = usePolling(
    useCallback(
      async (read: PollFetcher) => {
        if (enabled) setSnapshot(await read<HostLimits>('/apps/host-limits', null));
      },
      [enabled],
    ),
    { pollMs: enabled && runtime ? 15000 : 0, timeoutMs: 10000 },
  );
  return { ...status, hostLimits: snapshot ?? cached };
}
