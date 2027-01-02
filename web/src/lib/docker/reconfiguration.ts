import {
  mappingPayload,
  type MappingDraft,
  type PortDraft,
  type ContainerTools,
  type MappingIssue,
} from './mappings';
import type { MessageKey } from '@/lib/i18n';

type Binding = { HostIp: string; HostPort: string };
export const resourceLimits = [
  ['cpus', 'containers.cpus', 0.01, 4096],
  ['memory', 'containers.memory', 6, 16777216],
  ['memory_reservation', 'containers.reservation', 6, 16777216],
  ['pids', 'containers.processLimit', 1, 4194304],
  ['cpu_shares', 'containers.cpuShares', 2, 262144],
] as const;
type LimitKey = (typeof resourceLimits)[number][0];
export interface EditableConfig {
  flags?: Record<string, boolean>;
  limits?: Record<LimitKey, number>;
  env_names: string[];
  ports: Record<string, Binding[] | null> | null;
  can_publish: boolean;
  publish_all: boolean;
  needs_ports: boolean;
  mounts: {
    type: string;
    mount: string;
    source: string | null;
    readonly: boolean;
    declared: boolean;
  }[];
  networks: string[];
}

export interface ConfigDraft {
  bulkEnv?: string;
  runtime?: boolean;
  limits: Partial<Record<LimitKey, { mode: 'keep' | 'set' | 'remove'; text: string }>>;
  replacePorts: boolean;
  mappings: MappingDraft;
  detach: string[];
  env: { id: number; name: string; value: string; existing?: boolean; unset?: boolean }[];
}

// Consecutive published ports can be one row. Keep different interfaces and
// protocols separate, including the IPv4 and IPv6 bindings of the same port.
function currentPorts(config: EditableConfig): PortDraft[] {
  const bindings = Object.entries(config.ports ?? {}).flatMap(([key, entries]) => {
    const [container, protocol] = key.split('/');
    return (entries ?? []).map(({ HostIp, HostPort }) => ({
      container: Number(container),
      protocol,
      address: HostIp || '',
      host: Number(HostPort || 0),
    }));
  });
  bindings.sort(
    (a, b) =>
      a.address.localeCompare(b.address) ||
      a.protocol.localeCompare(b.protocol) ||
      a.container - b.container ||
      a.host - b.host,
  );
  const ports: PortDraft[] = [];
  for (let i = 0; i < bindings.length; i++) {
    const first = bindings[i];
    let last = first;
    while (i + 1 < bindings.length) {
      const next = bindings[i + 1];
      if (
        next.address !== last.address ||
        next.protocol !== last.protocol ||
        next.container !== last.container + 1 ||
        next.host !== (last.host ? last.host + 1 : 0)
      )
        break;
      last = next;
      i++;
    }
    ports.push({
      id: -ports.length - 1,
      protocol: first.protocol,
      address: first.address,
      container: first === last ? String(first.container) : first.container + '-' + last.container,
      host: !first.host ? '' : first === last ? String(first.host) : first.host + '-' + last.host,
    });
  }
  return ports;
}

function samePorts(before: PortDraft[], after: PortDraft[]) {
  return (
    before.length === after.length &&
    before.every((p, i) => {
      const other = after[i];
      return (
        p.host === other.host &&
        p.address === other.address &&
        p.container === other.container &&
        p.protocol === other.protocol
      );
    })
  );
}

export function initialConfig(config?: EditableConfig): ConfigDraft {
  return {
    replacePorts: !!config?.needs_ports && !!config.can_publish,
    mappings: {
      ports: config ? currentPorts(config) : [],
      mounts: [],
      publishAll: !!config?.publish_all,
    },
    limits: {},
    env: [],
    detach: [],
  };
}

type Result = {
  issue?: MessageKey;
  row?: MappingIssue;
  patch?: Record<string, unknown>;
};

export function configurationPatch(
  config: EditableConfig | undefined,
  draft: ConfigDraft,
  tools: ContainerTools,
  remote: boolean,
  keepImage: boolean,
): Result {
  if (!config) return {};
  const { mappings, detach, env } = draft;
  const replacePorts =
    draft.replacePorts &&
    (config.needs_ports || mappings.publishAll || !samePorts(mappings.ports, currentPorts(config)));
  if (!replacePorts && config.needs_ports) return { issue: 'containers.resolvePorts' };
  const limits: Partial<Record<LimitKey, number>> = {};
  if (config.limits) {
    for (const [key, , min, max] of resourceLimits) {
      const field = draft.limits[key];
      if (!field || field.mode === 'keep') continue;
      const value = Number(field.text);
      if (
        field.mode === 'set' &&
        (!Number.isFinite(value) ||
          value < min ||
          value > max ||
          (key !== 'cpus' && !Number.isInteger(value)))
      )
        return { issue: 'containers.limitInvalid' };
      limits[key] = field.mode === 'remove' ? 0 : value;
    }
    const cap = limits.memory ?? config.limits.memory;
    const soft = limits.memory_reservation ?? config.limits.memory_reservation;
    if (
      (limits.memory !== undefined || limits.memory_reservation !== undefined) &&
      cap > 0 &&
      soft > cap
    )
      return { issue: 'containers.invalidReservation' };
  }
  if (
    !replacePorts &&
    !draft.runtime &&
    !env.length &&
    !draft.bulkEnv?.trim() &&
    !detach.length &&
    !mappings.mounts.length &&
    !Object.keys(limits).length
  )
    return {};
  if (replacePorts && !mappings.publishAll && mappings.ports.length > 64)
    return { issue: 'containers.portRowLimit' };
  const mapping = mappingPayload(mappings, tools, remote, !replacePorts);
  if ('issue' in mapping) return { issue: mapping.issue.reason, row: mapping.issue };
  for (const { mount, declared } of config.mounts) {
    const replacement = mappings.mounts.find((m) => m.mount === mount);
    if (!detach.includes(mount) && replacement)
      return {
        issue: 'containers.duplicateMount',
        row: { id: replacement.id, reason: 'containers.duplicateMount' },
      };
    if (detach.includes(mount) && declared && !replacement)
      return { issue: 'containers.replaceVolume' };
  }
  const names = new Set<string>();
  const unset: string[] = [];
  const lines: string[] = [];
  for (const line of draft.bulkEnv?.split(/\r?\n/) ?? []) {
    if (!line.trim()) continue;
    const name = line.slice(0, line.indexOf('='));
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*=/.test(line) ||
      names.has(name) ||
      config.env_names.includes(name)
    )
      return { issue: 'containers.envKeyConflict' };
    names.add(name);
    lines.push(line);
  }
  for (const row of env) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name) ||
      names.has(row.name) ||
      (!row.existing && config.env_names.includes(row.name))
    )
      return { issue: 'containers.envKeyConflict' };
    names.add(row.name);
    if (row.unset) unset.push(row.name);
    else lines.push(row.name + '=' + row.value);
  }
  return {
    patch: {
      ...limits,
      ...mapping.value,
      environment: lines.join('\n'),
      reconfigure: {
        keep_image: keepImage,
        replace_ports: replacePorts,
        detach,
        unset,
        runtime: draft.runtime || undefined,
      },
    },
  };
}
