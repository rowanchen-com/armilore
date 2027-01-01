import { useLocation } from 'react-router';
import { apiRequest } from '@/lib/api';

export interface AgentTarget {
  id: number;
  name: string;
  agent_ready: boolean;
  binding: string;
}

export interface HostNode extends Omit<AgentTarget, 'binding'> {
  binding: string | null;
  enrolled: boolean;
  group: string;
  host: string;
  port: number;
  endpoint: string;
  ssh_user: string;
  ssh_status: string;
  ssh_latency_ms: number;
  status: string;
  latency_ms: number;
  last_seen_at: number;
}

export function isAgentTarget(node: HostNode): node is HostNode & AgentTarget {
  return node.agent_ready && !!node.binding;
}

export function isControllerPath(path: string) {
  return /^\/(?:settings|nodes|mcp)(?:[/?#]|$)/.test(path);
}

function withTarget(path: string, id: string, binding: string) {
  const url = new URL(path, window.location.origin);
  url.searchParams.set('node', id);
  url.searchParams.set('binding', binding);
  return url.pathname + url.search + url.hash;
}

export function agentPath(path: string, node: AgentTarget) {
  return withTarget(path, String(node.id), node.binding);
}

export function useTargetPath() {
  const params = new URLSearchParams(useLocation().search);
  const id = params.get('node');
  const binding = params.get('binding');
  return (path: string) =>
    isControllerPath(path) || (id === null && binding === null)
      ? path
      : withTarget(path, id ?? '', binding ?? '');
}

const reports = new Set([
  'ping', 'telemetry', 'telemetry.history', 'inventory.list', 'tasks.log', 'logs.tail',
  'files.read', 'files.list', 'services.scan', 'firewall.status', 'docker.list', 'docker.detail',
]);

export async function agentCall<T>(
  node: AgentTarget,
  method: string,
  params: Record<string, unknown> = {},
  quiet = true,
  signal?: AbortSignal,
) {
  const readOnly = reports.has(method) ||
    (method === 'docker.files' && ['list', 'read', 'size'].includes(String(params.action)));
  const result = await apiRequest<{ data: T }>(`/nodes/${node.id}/rpc`, {
    method: 'POST',
    writeTarget: readOnly ? null : method.startsWith('docker.') ? '/containers' : '/nodes',
    body: JSON.stringify({ binding: node.binding, method, params }),
    silent: quiet,
    signal,
  });
  return result.data;
}
