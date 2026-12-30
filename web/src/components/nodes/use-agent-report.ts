import { useCallback, useState } from 'react';
import { type AgentTarget, agentCall } from '@/lib/agent-target';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

export interface AgentViewProps {
  node: AgentTarget;
  lock: (busy: boolean) => void;
}
type Snapshot<T> = { key: string; value: T; stamp: number };

export function useReport<T>(
  node: AgentTarget,
  method: string,
  params: Record<string, unknown>,
  interval: number | ((value: T | undefined) => number) = 0,
  delayMs = 0,
) {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>();
  const payload = JSON.stringify(params);
  const key = [node.id, node.binding, method, payload].join('|');
  const { id, binding, name, agent_ready } = node;
  const run = useCallback(
    async (_read: PollFetcher, signal: AbortSignal, background: boolean) => {
      const request = JSON.parse(payload);
      if (method === 'inventory.list' || method === 'tasks.log') request.background = background;
      const value = await agentCall<T>(
        { id, binding, name, agent_ready },
        method,
        request,
        true,
        signal,
      );
      signal.throwIfAborted();
      setSnapshot({ key, value, stamp: Date.now() });
    },
    [key, id, binding, name, agent_ready, method, payload],
  );
  const latest = snapshot?.key === key ? snapshot : undefined;
  const pollMs = typeof interval === 'function' ? interval(latest?.value) : interval;
  const { loadError, refresh, loading } = usePolling(run, { pollMs, delayMs });
  const current = !loadError ? latest : undefined;
  return {
    data: current?.value,
    error: loadError,
    stamp: current?.stamp,
    loading,
    reload: refresh,
  };
}
