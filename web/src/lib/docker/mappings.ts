import type { DockerList } from './api';
import type { MessageKey } from '@/lib/i18n';

export type ContainerTools = DockerList['container_tools'];
export type PortDraft = {
  id: number;
  address: string;
  host: string;
  container: string;
  protocol: string;
};
export type MountDraft = {
  id: number;
  type: 'volume' | 'bind' | 'tmpfs';
  size: string;
  mode: string;
  file?: boolean;
  source: string;
  mount: string;
  readonly: boolean;
  noCopy: boolean;
  propagation: string;
};
export type MappingDraft = {
  ports: PortDraft[];
  publishAll: boolean;
  mounts: MountDraft[];
};
export type MappingIssue = { id: number; reason: MessageKey };
type Range = { start: number; end: number };
type Binding = { address: string; protocol: string; host?: Range; container: Range };

function parseRange(value: string) {
  if (!/^\d{1,5}(?:-\d{1,5})?$/.test(value.trim())) return;
  const [start, end = start] = value.trim().split('-').map(Number);
  if (start > 0 && end >= start && end <= 65535) return { start, end };
}

function ipAddress(raw: string) {
  const ip = raw.trim();
  if (
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) &&
    ip.split('.').every((n) => String(+n) === n && +n <= 255)
  )
    return ip;
  const value = ip.replace(/^\[(.+)\]$/, '$1');
  if (!value.includes(':') || !/^[a-fA-F0-9:.]+$/.test(value)) return;
  try {
    const canonical = new URL('http://[' + value + ']/').hostname.slice(1, -1);
    const mapped = canonical.match(/^::ffff:([0-9a-f]+):([0-9a-f]+)$/);
    if (mapped)
      return mapped
        .slice(1)
        .flatMap((n) => {
          const word = parseInt(n, 16);
          return [word >> 8, word & 255];
        })
        .join('.');
    return canonical;
  } catch {
    return;
  }
}

const overlaps = (a: Range, b: Range) => a.start <= b.end && b.start <= a.end;
const wildcard = (ip: string) => ip === '0.0.0.0' || ip === '::';
function conflicts(a: Binding, b: Binding) {
  if (a.protocol !== b.protocol) return false;
  if (!a.host || !b.host)
    return !a.host && !b.host && a.address === b.address && overlaps(a.container, b.container);
  return (
    a.address.includes(':') === b.address.includes(':') &&
    (a.address === b.address || wildcard(a.address) || wildcard(b.address)) &&
    overlaps(a.host, b.host)
  );
}

export function validMountPath(value: string) {
  return (
    value.startsWith('/') &&
    new TextEncoder().encode(value).length <= 4096 &&
    !/\p{Cc}/u.test(value) &&
    value
      .slice(1)
      .split('/')
      .every((part) => part && part !== '.' && part !== '..')
  );
}

export function mappingPayload(
  draft: MappingDraft,
  tools: ContainerTools,
  remote: boolean,
  isolated: boolean,
):
  | { issue: MappingIssue }
  | { value: { ports: BindingRequest[]; mounts: MountRequest[]; publish_all?: boolean } } {
  const ports: BindingRequest[] = [];
  const mounts: MountRequest[] = [];
  const bindings: Binding[] = [];
  const destinations = new Set<string>();
  const publishAll = !!tools && !isolated && draft.publishAll;
  let count = 0;
  if (!isolated && !publishAll) {
    for (const row of draft.ports) {
      const { id, protocol } = row;
      const address = ipAddress(row.address);
      if (!address) return { issue: { id, reason: 'containers.invalidBindAddress' } };
      const host = parseRange(row.host);
      const container = parseRange(row.container);
      if (
        !container ||
        ((!tools || row.host.trim()) && !host) ||
        (host && host.end - host.start !== container.end - container.start)
      )
        return { issue: { id, reason: 'containers.invalidPortRange' } };
      count += container.end - container.start + 1;
      if (count > 1024) return { issue: { id, reason: 'containers.tooManyPorts' } };
      const binding = { address, protocol, container, host };
      if (bindings.some((other) => conflicts(binding, other)))
        return { issue: { id, reason: 'containers.portOverlap' } };
      bindings.push(binding);
      const request: BindingRequest = {
        host: host?.start ?? 0,
        container: container.start,
        protocol,
      };
      if (tools) {
        request.address = address;
        if (!host) request.random = true;
        if (host && host.end !== host.start) request.host_end = host.end;
        if (container.end !== container.start) request.container_end = container.end;
      } else {
        request.public = address === '0.0.0.0';
        if (
          !host ||
          host.end !== host.start ||
          container.end !== container.start ||
          protocol === 'sctp' ||
          (!request.public && address !== '127.0.0.1')
        )
          return { issue: { id, reason: 'containers.invalidPortRange' } };
      }
      ports.push(request);
    }
  }
  for (const row of draft.mounts) {
    const { id, mount, source, readonly } = row;
    if (!validMountPath(mount)) return { issue: { id, reason: 'containers.invalidMountPath' } };
    if (destinations.has(mount)) return { issue: { id, reason: 'containers.duplicateMount' } };
    destinations.add(mount);
    if (row.type === 'tmpfs') {
      const size = Number(row.size);
      if (
        !tools ||
        !Number.isInteger(size) ||
        size < 1 ||
        size > 16777216 ||
        !/^[0-7]{3,4}$/.test(row.mode)
      )
        return { issue: { id, reason: 'containers.invalidTmpfs' } };
      mounts.push({ mount, readonly, tmpfs_mib: size, tmpfs_mode: row.mode });
    } else if (row.type === 'bind') {
      if (!tools || !validMountPath(source))
        return { issue: { id, reason: 'containers.invalidMountPath' } };
      if (
        remote &&
        ![tools.docker, tools.sites].some(
          (root) => source === root || source.startsWith(root + '/'),
        )
      )
        return { issue: { id, reason: 'containers.managedBindOnly' } };
      mounts.push({ mount, readonly, bind: source, propagation: row.propagation });
    } else {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(source.trim()))
        return { issue: { id, reason: 'containers.invalidVolumeName' } };
      mounts.push({
        mount,
        readonly,
        volume: source.trim(),
        ...(tools && row.noCopy ? { no_copy: true } : {}),
      });
    }
  }
  return { value: { ports, mounts, ...(publishAll ? { publish_all: true } : {}) } };
}

type BindingRequest = {
  host: number;
  container: number;
  protocol: string;
  address?: string;
  public?: boolean;
  host_end?: number;
  container_end?: number;
  random?: boolean;
};
type MountRequest = {
  mount: string;
  readonly: boolean;
  volume?: string;
  bind?: string;
  propagation?: string;
  no_copy?: boolean;
  tmpfs_mib?: number;
  tmpfs_mode?: string;
};
