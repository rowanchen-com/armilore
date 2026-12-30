import { useEffect, useState } from 'react';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { dockerSamples, type ContainerUsage, type DockerList } from '@/lib/docker/api';
import type { DockerRow } from '@/lib/docker/resources';

interface Report {
  ids: string;
  inventory: DockerList;
  received?: number;
  samples: Record<string, ContainerUsage>;
  error?: string;
}

export function useContainerSamples(rows: DockerRow[], inventory?: DockerList, node?: AgentTarget) {
  const [report, setReport] = useState<Report>();
  const [attempt, setAttempt] = useState(0);
  // Render and selection changes must not restart the CLI. A new inventory
  // deliberately resamples the same IDs after a manual or scheduled refresh.
  const ids = inventory?.batch_stats
    ? rows
        .filter((row) => row.State === 'running' && row.ID)
        .map((row) => row.ID)
        .sort()
        .join(',')
    : '';
  useEffect(() => {
    if (!ids || !inventory) return;
    const current = inventory;
    let request: AbortController | undefined;
    let timer: number | undefined;
    function stop() {
      window.clearTimeout(timer);
      request?.abort();
    }
    function schedule() {
      stop();
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        const controller = new AbortController();
        request = controller;
        const { signal } = controller;
        dockerSamples(ids.split(','), node, signal)
          .then((samples) => {
            if (!signal.aborted)
              setReport({ ids, inventory: current, samples, received: Date.now() / 1000 });
          })
          .catch((err: unknown) => {
            if (!signal.aborted)
              setReport({ ids, inventory: current, samples: {}, error: errorMessage(err) });
          })
          .finally(() => {
            if (!signal.aborted) document.removeEventListener('visibilitychange', schedule);
          });
      }, 180);
    }
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      stop();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [ids, inventory, node, attempt]);
  const data = ids && report?.ids === ids ? report : undefined;
  function retry() {
    setReport(undefined);
    setAttempt((n) => n + 1);
  }
  return { data, sampling: !!ids && data?.inventory !== inventory, retry };
}
