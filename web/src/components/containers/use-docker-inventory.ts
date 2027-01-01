import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { cacheWriter, getCachedResponse } from '@/lib/query-cache';
import { containerCounts, type DockerResource, type DockerRow } from '@/lib/docker/resources';
import { dockerList, dockerSystem, type DockerList, type DockerListMode } from '@/lib/docker/api';

interface Snapshot {
  kind: DockerResource;
  result: DockerList;
  refresh: number;
  counts?: ReturnType<typeof containerCounts>;
  warning?: string;
}

function dockerScopeKey(node?: AgentTarget) {
  return node ? `${node.id}:${node.binding}` : 'local';
}

function dockerListKey(tab: DockerResource, node?: AgentTarget) {
  return `docker:list:${dockerScopeKey(node)}:${tab}`;
}

function dockerCountsKey(node?: AgentTarget) {
  return `docker:counts:${dockerScopeKey(node)}`;
}

export function useDockerInventory(
  tab: DockerResource,
  refresh: number,
  node?: AgentTarget,
  scope: 'local' | 'page' = 'local',
) {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(() => {
    const cached = getCachedResponse<DockerList>(dockerListKey(tab, node));
    if (!cached) return undefined;
    const cachedCounts =
      (cached.available && cached.containers ? containerCounts(cached.containers) : undefined) ??
      getCachedResponse<ReturnType<typeof containerCounts>>(dockerCountsKey(node));
    return { kind: tab, result: cached, refresh, counts: cachedCounts };
  });
  const lastRefreshRef = useRef(refresh);
  const loading = snapshot?.kind !== tab || snapshot.refresh !== refresh;
  const result = snapshot?.kind === tab ? snapshot.result : undefined;
  const counts = snapshot?.refresh === refresh ? snapshot.counts : undefined;

  const read = useCallback(
    (signal: AbortSignal, mode: DockerListMode) => {
      const list = cacheWriter(dockerListKey(tab, node), signal);
      const totals = cacheWriter(dockerCountsKey(node), signal);
      return dockerList(tab, node, signal, mode)
        .catch((err: unknown): DockerList => ({
          available: false,
          writable: false,
          error: errorMessage(err),
        }))
        .then((res) => {
          if (signal.aborted) return;
          const fresh =
            res.available && res.containers ? containerCounts(res.containers) : undefined;
          if (res.available) {
            list.save(res);
            if (fresh) totals.save(fresh);
          }
          setSnapshot((prev) => {
            if (mode === 'background' && (prev?.kind !== tab || prev.refresh !== refresh)) {
              return prev;
            }
            if (mode === 'background' && !res.available && prev) {
              return { ...prev, warning: res.error || 'Docker' };
            }
            return {
              kind: tab,
              result: res,
              refresh,
              counts: tab === 'containers' || prev?.refresh !== refresh ? fresh : prev.counts,
            };
          });
        })
        .finally(() => {
          list.dispose();
          totals.dispose();
        });
    },
    [node, refresh, tab],
  );

  useEffect(() => {
    const controller = new AbortController();
    const manualRefresh = refresh !== lastRefreshRef.current;
    lastRefreshRef.current = refresh;
    const cached = manualRefresh ? undefined : getCachedResponse<DockerList>(dockerListKey(tab, node));
    if (cached) {
      const cachedCounts =
        (cached.available && cached.containers ? containerCounts(cached.containers) : undefined) ??
        getCachedResponse<ReturnType<typeof containerCounts>>(dockerCountsKey(node));
      setSnapshot((prev) =>
        prev?.kind === tab && prev.refresh === refresh && prev.result === cached
          ? prev
          : {
              kind: tab,
              result: cached,
              refresh,
              counts: cachedCounts ?? (prev?.refresh === refresh ? prev.counts : undefined),
            },
      );
      void read(controller.signal, 'background');
    } else {
      void read(controller.signal, manualRefresh ? 'local' : scope);
    }
    return () => controller.abort();
  }, [node, read, refresh, scope, tab]);

  // A refresh outside the containers tab has no ps rows to count. Read just
  // State and Status once, then reuse the summary for this inventory revision.
  const needCounts =
    !loading &&
    tab !== 'containers' &&
    !counts &&
    result?.available &&
    (!node || result.docker_overview);
  useEffect(() => {
    if (!needCounts) return;
    const controller = new AbortController();
    const writer = cacheWriter(dockerCountsKey(node), controller.signal);
    dockerSystem<DockerRow[]>('container_states', node, controller.signal)
      .then((states) => {
        if (controller.signal.aborted) return;
        const counts = containerCounts(states);
        writer.save(counts);
        setSnapshot((prev) =>
          prev?.refresh === refresh && !prev.counts ? { ...prev, counts } : prev,
        );
      })
      .catch(() => {
        // The daemon totals remain usable when detailed health is unavailable.
      })
      .finally(writer.dispose);
    return () => controller.abort();
  }, [needCounts, node, refresh]);

  return {
    loading,
    result,
    counts,
    read,
    warning: !loading && snapshot.warning,
    showOverview: !node || snapshot?.result.docker_overview,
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
