import { apiRequest } from '@/lib/api';
import { agentCall, type AgentTarget } from '@/lib/agent-target';

export type ComposeVersion = {
  id: string;
  created_at: number;
  action: 'archive' | 'edit' | 'deploy';
};

export type ProjectDocument = {
  text: string;
  revision: string;
  dotenv?: string;
  env_revision?: string;
  archived?: boolean;
  history?: ComposeVersion[];
};

export function projectDocument(
  target: string,
  node?: AgentTarget,
  signal?: AbortSignal,
  snapshot = '',
) {
  const params = { kind: 'compose', target, ...(snapshot ? { snapshot } : {}) };
  return node
    ? agentCall<ProjectDocument>(node, 'docker.detail', params, false, signal)
    : apiRequest<ProjectDocument>('/containers/detail?' + new URLSearchParams(params), { signal });
}

export function projectOperation(
  target: string,
  current: ProjectDocument,
  text: string,
  dotenv: string,
  hasEnv: boolean,
  apply: boolean,
  pull: boolean,
) {
  return {
    action: apply ? 'compose.apply' : 'compose.save',
    target,
    revision: current.revision,
    env_revision: current.env_revision,
    yaml: text,
    ...(hasEnv && (dotenv !== current.dotenv || !current.env_revision) ? { dotenv } : {}),
    ...(!hasEnv && current.env_revision ? { remove_dotenv: true } : {}),
    ...(apply ? { confirm: target, pull_always: pull } : {}),
  };
}
