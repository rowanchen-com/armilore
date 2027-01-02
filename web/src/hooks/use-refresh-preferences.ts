import { useState } from 'react';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';

export const refreshIntervals = [0, 5, 15, 30];

export function useRefreshSeconds(key: string, initial = 0, options = refreshIntervals) {
  return usePanelCacheState(
    'refresh',
    key,
    initial,
    (value) => typeof value === 'number' && options.includes(value),
  );
}

// Scrolling back or opening Find pauses the viewer without changing the saved switch.
export function useLogFollow(key: string, initial: boolean) {
  const [enabled, setEnabled] = usePanelCacheState('refresh', key, initial);
  const [paused, setPaused] = useState<string>();
  function setFollow(active: boolean) {
    setPaused(undefined);
    setEnabled(active);
  }
  return {
    polling: enabled,
    follow: enabled && paused !== key,
    setFollow,
    onFollowChange: (active: boolean) => setPaused(active ? undefined : key),
  };
}
