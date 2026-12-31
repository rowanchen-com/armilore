import { apiRequest } from '@/lib/api';
import { agentCall, type AgentTarget } from '@/lib/agent-target';
import type { DockerResource, DockerRow } from './resources';

export type Detail = {
  kind: 'image' | 'logs' | 'compose_logs' | 'inspect' | 'stats' | 'volume' | 'network';
  target: string;
  name: string;
  service?: string;
  member?: string;
};

export type DetailOptions = {
  tail?: number;
  since?: number;
  service?: string;
  member?: string;
  image_tag?: string;
  start?: number;
  end?: number;
  export?: boolean;
};
export function detailPath(
  kind: string,
  target: string,
  {
    tail = 200,
    since = 0,
    service,
    member,
    image_tag,
    start,
    end,
    export: download,
  }: DetailOptions = {},
) {
  return (
    '/containers/detail?' +
    new URLSearchParams({
      kind,
      target,
      tail: String(tail),
      since: String(since),
      ...(service ? { service } : {}),
      ...(member ? { member } : {}),
      ...(image_tag ? { image_tag } : {}),
      ...(start != null && end != null ? { start: String(start), end: String(end) } : {}),
      ...(download ? { export: 'true' } : {}),
    })
  );
}

export type Replacement = {
  volumes?: { source: string; destination: string } | null;
  original: string;
  candidate?: string | null;
  name: string;
  image: string;
  revision: string;
  phase: 'preparing' | 'switching' | 'ready' | 'restoring' | 'finishing';
  running: boolean;
};

export type DockerRequirements = {
  engine: string | null;
  compose: string | null;
  can_setup: boolean;
};

export type DockerList = {
  replacements?: Replacement[] | null;
  available: boolean;
  writable: boolean;
  manage?: boolean;
  docker_overview?: boolean;
  batch_stats?: boolean;
  volume_snapshots?: boolean;
  volume_switch?: boolean;
  log_tools?: { max_days: number; export_lines: number; export_bytes: number } | null;
  scoped_prune?: boolean;
  compose_history?: boolean;
  compose_services?: boolean;
  terminal?: boolean;
  requirements?: DockerRequirements;
  interfaces?: string[];
  container_files?: boolean;
  container_tools?: {
    reconfigure?: boolean;
    batch_replace?: boolean;
    image_check?: boolean;
    docker: string;
    sites: string;
    max_stop_seconds: number;
    ulimits: string[];
  } | null;
  image_tools?: { commit?: boolean; docker: string; backup: string; sites: string } | null;
  error?: string;
} & Partial<Record<DockerResource, DockerRow[]>>;

type AgentList = Omit<DockerList, 'writable'> & {
  items: DockerRow[];
  compose_manage?: boolean;
};

export type DockerListMode = 'local' | 'background' | 'page';

// A node selection is binding. Even option lists in editors must never use
// the controller's Docker daemon as a fallback for a failed agent request.
export async function dockerList(
  kind: DockerResource,
  node?: AgentTarget,
  signal?: AbortSignal,
  mode: DockerListMode = 'local',
): Promise<DockerList> {
  const background = mode === 'background';
  if (!node) {
    return apiRequest<DockerList>('/containers?kind=' + kind, {
      silent: mode !== 'page',
      trackProgress: mode === 'page',
      signal,
    });
  }
  const { items, ...info } = await agentCall<AgentList>(
    node,
    'docker.list',
    { kind, background },
    true,
    signal,
  );
  const writable = kind === 'compose' ? info.compose_manage : info.manage;
  return { ...info, writable: info.available && !!writable, [kind]: items };
}

export interface ContainerUsage {
  CPUPerc: string;
  MemUsage: string;
  MemPerc: string;
  NetIO: string;
  BlockIO: string;
  PIDs: string;
}

export function dockerSamples(ids: string[], node: AgentTarget | undefined, signal: AbortSignal) {
  type Report = Record<string, ContainerUsage>;
  return node
    ? agentCall<Report>(
        node,
        'docker.detail',
        { kind: 'batch_stats', target: 'containers', ids },
        true,
        signal,
      )
    : apiRequest<Report>('/containers/stats', {
        method: 'POST',
        body: JSON.stringify({ ids }),
        signal,
        silent: true,
      });
}

export function dockerSystem<T>(
  kind: 'overview' | 'disk_usage' | 'container_states',
  node: AgentTarget | undefined,
  signal: AbortSignal,
) {
  if (node) return dockerDetail<T>(kind, 'system', node, signal);
  const paths = {
    overview: '/containers/overview?disk=false',
    disk_usage: '/containers/disk-usage',
    container_states: detailPath('container_states', 'system'),
  };
  return apiRequest<T>(paths[kind], { signal, silent: true });
}

export function dockerDetail<T>(
  kind: string,
  target: string,
  node?: AgentTarget,
  signal?: AbortSignal,
  options: DetailOptions = {},
) {
  return node
    ? agentCall<T>(node, 'docker.detail', { kind, target, ...options }, true, signal)
    : apiRequest<T>(detailPath(kind, target, options), { signal });
}
