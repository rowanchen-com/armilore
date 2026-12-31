import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
import type { HostNode } from '@/lib/agent-target';

export interface NodeDirectory {
  nodes: HostNode[];
  loading: boolean;
  error: string;
  reload: () => Promise<void>;
}

// The header, task window and node manager must see the same binding after enrollment.
export function useNodeDirectory(
  enabled: boolean,
  scope: string,
  refreshSeed: number,
): NodeDirectory {
  const [directory, setDirectory] = useState<Omit<NodeDirectory, 'reload'>>(() => {
    const cached = enabled ? getCachedResponse<HostNode[]>('/nodes') : undefined;
    return {
      nodes: cached ?? [],
      loading: enabled && cached === undefined,
      error: '',
    };
  });
  const request = useRef<AbortController | null>(null);
  const fetchDirectory = useCallback(() => {
    if (!enabled) return Promise.resolve();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    return apiRequest<HostNode[]>('/nodes', {
      silent: true,
      signal: controller.signal,
    })
      .then(
        (nodes) => {
          if (!controller.signal.aborted) {
            setCachedResponse('/nodes', nodes);
            setDirectory({ nodes, loading: false, error: '' });
          }
        },
        (err: unknown) => {
          if (!controller.signal.aborted)
            setDirectory((old) => ({
              nodes: old.nodes,
              loading: false,
              error: errorMessage(err),
            }));
        },
      )
      .finally(() => {
        if (request.current === controller) request.current = null;
      });
  }, [enabled]);

  useEffect(() => {
    void fetchDirectory();
    return () => request.current?.abort();
  }, [fetchDirectory, scope, refreshSeed]);

  const reload = useCallback(() => {
    setDirectory((old) => ({ ...old, loading: true, error: '' }));
    return fetchDirectory();
  }, [fetchDirectory]);
  return { ...directory, reload };
}
