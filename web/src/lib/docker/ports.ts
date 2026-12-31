export interface ContainerPort {
  raw: string;
  target: string;
  host?: string;
  published?: string;
  protocol?: string;
  ipv6?: boolean;
}

// Docker may combine adjacent ports into ranges and emit a separate IPv6 binding.
export function containerPorts(raw: string) {
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map((line): ContainerPort => {
      const match = line.match(/^(?:(.+):(\d+(?:-\d+)?)->)?(\d+(?:-\d+)?)\/(tcp|udp|sctp)$/i);
      if (!match) return { raw: line, target: line };
      const [, address, published, target, protocol] = match;
      const ip = address?.replace(/^\[|\]$/g, '');
      const ipv6 = ip?.includes(':');
      return {
        raw: line,
        target,
        protocol: protocol.toLowerCase(),
        published,
        ipv6,
        host: ipv6 ? '[' + ip + ']' : ip,
      };
    });
}

export function portTarget(port: ContainerPort) {
  return port.protocol ? port.target + '/' + port.protocol : port.target;
}
export function portSource(port: ContainerPort) {
  return port.published ? port.host + ':' + port.published : '';
}

export function proxyPort(port: ContainerPort) {
  if (
    port.protocol !== 'tcp' ||
    !port.published ||
    !['127.0.0.1', '0.0.0.0'].includes(port.host || '')
  )
    return;
  const n = Number(port.published);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
}

export function proxyScheme(port: ContainerPort): 'http' | 'https' {
  return port.protocol === 'tcp' && port.target === '443' ? 'https' : 'http';
}

export function proxyLink(port: ContainerPort) {
  const published = proxyPort(port);
  if (!published) return;
  return {
    published,
    href: `/websites?proxyPort=${published}&proxyScheme=${proxyScheme(port)}`,
  };
}

export function matchesPort(port: ContainerPort, query: string) {
  if (!/^\d+$/.test(query)) return port.raw.toLowerCase().includes(query);
  const value = Number(query);
  return [port.published, port.target].some((range) => {
    if (!range) return false;
    const [min, max = min] = range.split('-').map(Number);
    return min <= value && value <= max;
  });
}
