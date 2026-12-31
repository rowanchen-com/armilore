import type { MessageKey, Translate } from '@/lib/i18n';

const stateKeys: Record<string, MessageKey> = {
  running: 'common.running',
  stopped: 'common.stopped',
  paused: 'dk.paused',
  starting: 'apps.status.starting',
  created: 'containers.created',
  exited: 'containers.exited',
  dead: 'containers.dead',
  restarting: 'containers.restarting',
  removing: 'containers.removing',
  healthy: 'containers.healthy',
  unhealthy: 'containers.unhealthy',
};

export function dockerState(state: string | undefined, t: Translate) {
  if (!state) return '—';
  return Object.hasOwn(stateKeys, state) ? t(stateKeys[state]) : state;
}

export const resources = ['containers', 'compose', 'images', 'networks', 'volumes'] as const;
export type DockerResource = (typeof resources)[number];
export const containerActions = [
  ['start', 'containers.start', ['created', 'exited']],
  ['stop', 'containers.stop', ['running', 'restarting']],
  ['restart', 'containers.restart', ['running']],
  ['pause', 'containers.pause', ['running']],
  ['unpause', 'containers.unpause', ['paused']],
  ['kill', 'containers.kill', ['running', 'restarting']],
  ['remove', 'common.delete', ['created', 'exited', 'dead']],
] as const;

export const pruneActions = {
  containers: 'container.prune',
  images: 'image.prune',
  volumes: 'volume.prune',
  networks: 'network.prune',
  cache: 'builder.prune',
} as const;
export type PruneAction = (typeof pruneActions)[keyof typeof pruneActions];

export interface NetworkPool {
  Subnet?: string;
  Gateway?: string;
  IPRange?: string;
}

export type DockerRow = Partial<
  Record<
    | 'ID'
    | 'Names'
    | 'Name'
    | 'Image'
    | 'Ports'
    | 'State'
    | 'Status'
    | 'Health'
    | 'Networks'
    | 'Repository'
    | 'Tag'
    | 'Size'
    | 'CreatedAt'
    | 'Driver'
    | 'Scope'
    | 'Mountpoint'
    | 'ComposeProject'
    | 'ComposeService'
    | 'ConfigFiles',
    string
  >
> & {
  IPAM?: NetworkPool[];
  PanelNetwork?: boolean;
  Reserved?: boolean;
  Internal?: boolean;
  ExitCode?: number;
  Managed?: boolean;
  Protected?: boolean;
  Deployed?: boolean;
  Usage?: number;
  References?: string[];
  Revision?: string;
  VolumeBytes?: number;
  RestoredFrom?: string | null;
  AppBackup?: number | null;
  Archivable?: boolean;
  ActiveUsers?: string[];
  Dangling?: boolean;
};

// Docker stats uses decimal units for I/O and binary units for memory.
export function dockerBytes(raw: string) {
  const value = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([kmgtpe]?)(i?)B$/i);
  if (!value) return undefined;
  const power = ' kmgtpe'.indexOf(value[2].toLowerCase());
  const n = Number(value[1]) * Math.pow(value[3] ? 1024 : 1000, power);
  return Number.isFinite(n) ? n : undefined;
}

export interface ContainerMember {
  id: string;
  name: string;
  state: string;
  service?: string;
}

export type ContainerState = Pick<
  DockerRow,
  'State' | 'Status' | 'Health' | 'ExitCode' | 'Deployed'
>;
export function containerHealth(row: ContainerState) {
  return row.Health || row.Status?.match(/\((?:health: )?(healthy|unhealthy|starting)\)/)?.[1];
}

export function resourceStatus(row: ContainerState, t: Translate) {
  if (row.Deployed === false) return t('containers.offline');
  if (!row.State) {
    // Compose can return a mix of counts, e.g. "running(2), exited(1)".
    return (row.Status ?? '').replace(/\b[a-z]+(?=\(\d+\))/g, (state) => dockerState(state, t));
  }
  const label = dockerState(row.State, t);
  const check = containerHealth(row);
  if (check) return label + ' · ' + dockerState(check, t);
  const exit = row.State === 'exited' && row.Status?.match(/\(\d+\)/)?.[0];
  return exit ? label + ' ' + exit : label;
}

export function containerProblem(row: ContainerState) {
  return (
    row.State === 'dead' ||
    row.State === 'restarting' ||
    (row.State === 'running' && containerHealth(row) === 'unhealthy') ||
    (row.State === 'exited' &&
      (row.ExitCode != null ? row.ExitCode !== 0 : /\([1-9]\d*\)/.test(row.Status || '')))
  );
}

function containerGroup(row: ContainerState) {
  switch (row.State) {
    case 'created':
    case 'exited':
    case 'dead':
      return 'stopped';
    default:
      return row.State;
  }
}

export const healthFilters = ['healthy', 'unhealthy', 'starting'];

export function containerCounts(rows: DockerRow[]) {
  const byFilter = new Map<string, number>();
  let issues = 0;
  for (const row of rows) {
    const group = containerGroup(row);
    const check = containerHealth(row);
    if (group) byFilter.set(group, (byFilter.get(group) ?? 0) + 1);
    if (check && healthFilters.includes(check)) byFilter.set(check, (byFilter.get(check) ?? 0) + 1);
    if (containerProblem(row)) issues++;
  }
  return {
    containers: rows.length,
    containers_running: byFilter.get('running') ?? 0,
    containers_paused: byFilter.get('paused') ?? 0,
    containers_stopped: byFilter.get('stopped') ?? 0,
    issues,
    byFilter,
  };
}

export function matchesResource(row: DockerRow, filter: string) {
  switch (filter) {
    case '':
      return true;
    case 'dangling':
      return !!row.Dangling;
    case 'unused':
      return row.Usage === 0;
    case 'used':
      return (row.Usage ?? 0) > 0;
    case 'issues':
      return containerProblem(row);
    default:
      return healthFilters.includes(filter)
        ? containerHealth(row) === filter
        : containerGroup(row) === filter;
  }
}
