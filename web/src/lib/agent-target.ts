import { useLocation } from 'react-router';
import { api } from '@/lib/api';

export interface AgentTarget {
  id: number;
  name: string;
  agent_ready: boolean;
  binding: string;
}

export function agentPath(path: string, node: AgentTarget) {
  return path + '?' + new URLSearchParams({ node: String(node.id), binding: node.binding });
}

// Settings and the cross-node task ledger belong to the controller.
export function useTargetPath() {
  const params = new URLSearchParams(useLocation().search);
  const id = params.get('node');
  const binding = params.get('binding');
  return (path: string) =>
    path === '/settings' || path === '/tasks' || (id === null && binding === null)
      ? path
      : path + '?' + new URLSearchParams({ node: id ?? '', binding: binding ?? '' });
}

export async function agentCall<T>(
  node: AgentTarget,
  method: string,
  params: Record<string, unknown> = {},
  quiet = true,
) {
  const result = await api.post<{ data: T }>(
    `/nodes/${node.id}/rpc`,
    { binding: node.binding, method, params },
    quiet,
  );
  return result.data;
}
