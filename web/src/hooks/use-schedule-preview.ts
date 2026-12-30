import { useCallback, useEffect, useState } from 'react';
import { usePolling } from '@/hooks/use-polling';
import { apiRequest } from '@/lib/api';
import type { TimingError } from '@/lib/schedules/jobs';

interface Preview {
  times: number[];
  local: string[];
  server_time_ms: number;
  issue?: TimingError;
}

export function useSchedulePreview(expression: string, timezone: string) {
  const request = JSON.stringify({ expression: expression.trim(), timezone });
  const [result, setResult] = useState<Preview & { request: string }>();
  const fetchPreview = useCallback(
    async (_: unknown, signal: AbortSignal) => {
      const data = await apiRequest<Preview>('/schedules/preview', {
        method: 'POST',
        body: request,
        silent: true,
        signal,
      });
      if (!signal.aborted) setResult({ ...data, request });
    },
    [request],
  );
  const { loadError, refresh } = usePolling(fetchPreview, { pollMs: 0, delayMs: 250 });
  const preview = result?.request === request ? result : undefined;
  useEffect(() => {
    if (!preview?.times.length || loadError) return;
    // Use the server's clock. Refresh as soon as the first run has passed.
    const delay = Math.min(300000, preview.times[0] * 1000 - preview.server_time_ms);
    const refreshVisible = () => {
      if (!document.hidden) refresh();
    };
    const timer = window.setTimeout(refreshVisible, delay);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [loadError, preview, refresh]);

  return { preview, loadError, refresh, valid: !loadError && !!preview?.times.length };
}
