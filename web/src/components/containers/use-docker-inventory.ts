import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import type { DockerResource } from '@/lib/docker/resources';
import { dockerList, type DockerList, type DockerListMode } from '@/lib/docker/api';

interface Snapshot {
  key?: string;
  refresh: number;
  supportsOverview: boolean;
  result?: DockerList;
  warning?: string;
}

export function useDockerInventory(
  tab: DockerResource | undefined,
  refresh: number,
  node?: AgentTarget,
  scope: 'local' | 'page' = 'local',
) {
  const target = node ? `${node.id}:${node.binding}` : 'local';
  const key = tab && `docker:list:${target}:${tab}`;
  function initial(supportsOverview = false): Snapshot {
    const result = key ? getCachedResponse<DockerList>(key) : undefined;
    return {
      key,
      refresh,
      result,
      supportsOverview: result ? !!result.docker_overview : supportsOverview,
    };
  }
  const [snapshot, setSnapshot] = useState(() => initial());
  // The workspace is keyed by node binding. Keep its advertised capabilities
  // while switching tabs, but never carry rows over to the next resource.
  if (snapshot.key !== key) setSnapshot(initial(snapshot.supportsOverview));
  const lastRefresh = useRef(refresh);
  const loading = !!key && (!snapshot.result || snapshot.refresh !== refresh);
  const read = useCallback(
    (signal: AbortSignal, mode: DockerListMode) => {
      if (!tab || !key) return Promise.resolve();
      const writer = cacheWriter(key, signal);
      return dockerList(tab, node, signal, mode)
        .catch((err: unknown): DockerList => ({
          available: false,
          writable: false,
          error: errorMessage(err),
        }))
        .then((result) => {
          if (signal.aborted) return;
          if (result.available) writer.save(result);
          setSnapshot((previous) => {
            if (previous.key !== key) return previous;
            if (mode === 'background' && previous.result?.available && !result.available) {
              return { ...previous, warning: result.error || 'Docker' };
            }
            return {
              key,
              result,
              refresh,
              supportsOverview: result.available
                ? !!result.docker_overview
                : previous.supportsOverview,
            };
          });
        })
        .finally(writer.dispose);
    },
    [key, node, refresh, tab],
  );

  useEffect(() => {
    const manualRefresh = refresh !== lastRefresh.current;
    lastRefresh.current = refresh;
    if (!key) return;
    const controller = new AbortController();
    const mode = manualRefresh ? 'local' : getCachedResponse(key) ? 'background' : scope;
    void read(controller.signal, mode);
    return () => controller.abort();
  }, [key, read, refresh, scope]);

  return {
    loading,
    result: snapshot.result,
    supportsOverview: snapshot.supportsOverview,
    read,
    warning: !loading && snapshot.warning,
  };
}

export function useInventoryRefresh(
  seconds: number,
  read: (signal: AbortSignal, mode: 'background') => Promise<void>,
) {
  useEffect(() => {
    if (!seconds) return;
    let timer: number | undefined;
    let request: AbortController | undefined;
    function stop() {
      window.clearTimeout(timer);
      request?.abort();
    }
    function schedule() {
      timer = window.setTimeout(tick, seconds * 1000);
    }
    async function tick() {
      if (document.hidden) return;
      const current = new AbortController();
      request = current;
      await read(current.signal, 'background');
      if (!current.signal.aborted) schedule();
    }
    function visibility() {
      stop();
      if (!document.hidden) void tick();
    }
    if (!document.hidden) schedule();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [read, seconds]);
}
