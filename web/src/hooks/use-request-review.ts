import { useEffect, useMemo, useState } from 'react';
import { apiRequest, errorMessage } from '@/lib/api';

// Match the response to the exact selection, including refreshes and A → B → A changes.
export function useRequestReview<T>(
  path: string,
  enabled: boolean,
  { body, timeout }: { body?: string; timeout?: number } = {},
) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(
    () => ({ path, body, enabled, attempt, timeout }),
    [path, body, enabled, attempt, timeout],
  );
  const [response, setResult] = useState<{ request: typeof request; value?: T; error?: string }>();
  const result = response?.request === request ? response : undefined;
  function refresh() {
    setAttempt((n) => n + 1);
  }
  useEffect(() => {
    if (!request.enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<T>(request.path, {
      method: request.body === undefined ? 'GET' : 'POST',
      body: request.body,
      signal: request.timeout
        ? AbortSignal.any([signal, AbortSignal.timeout(request.timeout)])
        : signal,
      silent: true,
    })
      .then((value) => {
        if (!signal.aborted) setResult({ request, value });
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setResult({ request, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [request]);

  return { review: result?.value, error: result?.error, loading: enabled && !result, refresh };
}
