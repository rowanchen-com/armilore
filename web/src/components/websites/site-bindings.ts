import type { MessageKey } from '@/lib/i18n';
import { domainValues } from './domain-values';
import type { SiteBinding, Website } from './types';

export interface BindingRow {
  domain: string;
  port: string;
  ssl: boolean;
}

export function parseBinding(line: string): BindingRow {
  const match = /^(?:(https?):\/\/)?(\[[\da-f:.]+\]|[^:/\s]+)(?::(\d+))?\/?$/i.exec(line.trim());
  if (!match) return { domain: line.trim(), port: '80', ssl: false };
  const scheme = match[1]?.toLowerCase();
  const port = match[3] ?? (scheme === 'https' ? '443' : '80');
  return { domain: match[2], port, ssl: scheme ? scheme === 'https' : Number(port) === 443 };
}

export function bindingLine(row: BindingRow) {
  const name = row.domain.trim();
  if (!name) return '';
  const prefix = row.ssl ? 'https://' : '';
  const host = name.includes(':') && !name.startsWith('[') ? '[' + name + ']' : name;
  return prefix + host + (row.port === '80' ? '' : ':' + row.port);
}

export function initialBindings(site?: Website): BindingRow[] {
  const bindings = site?.spec?.bindings;
  if (!bindings?.length)
    return [site?.primary_domain ?? '', ...(site?.spec?.aliases ?? [])].map(parseBinding);
  const implicitTls = !!site?.spec?.certificate_id && !bindings.some((b) => b.port === 80 || b.ssl);
  return bindings.map(({ domain, port, ssl }) => ({
    domain,
    port: String(port),
    ssl: ssl || implicitTls,
  }));
}

export function inspectBindings(rows: BindingRow[]) {
  const pairs = new Set<string>();
  const domains = new Set<string>();
  const protocols = new Map<number, boolean>();
  const bindings: SiteBinding[] = [];
  const issues = rows.map((row): MessageKey | undefined => {
    if (!row.domain.trim()) return;
    const {
      names: [domain],
      issues: [issue],
    } = domainValues([row.domain], 'site');
    if (issue) return issue;
    const port = Number(row.port);
    if (!/^\d{1,5}$/.test(row.port) || port < 1 || port > 65535) return 'apps.portRange';
    const key = domain + ':' + port;
    if (pairs.has(key)) return 'web.bindingDuplicate';
    if (
      (port === 80 && row.ssl) ||
      (port === 443 && !row.ssl) ||
      (protocols.has(port) && protocols.get(port) !== row.ssl)
    )
      return 'web.bindingProtocol';
    pairs.add(key);
    protocols.set(port, row.ssl);
    domains.add(domain);
    bindings.push({ domain, port, ssl: row.ssl });
  });
  const primary = domainValues([rows[0]?.domain ?? ''], 'site').names[0];
  domains.delete(primary);
  return { primary, aliases: [...domains], bindings, issues };
}

// A certificate adds 443 for a standard HTTP site. Custom-only sites use
// their own TLS ports, including certificates applied by a batch operation.
export function siteEndpoints(site: Website) {
  const rows = initialBindings(site);
  // Mirror the engine's server_port + host map. A port on one alias does
  // not create an address on the primary name or on any other alias.
  const sockets = new Map<number, { ssl: boolean; names: Set<string> }>();
  function bind(port: number, ssl: boolean, domain: string) {
    const socket = sockets.get(port) ?? { ssl, names: new Set<string>() };
    socket.names.add(domain);
    sockets.set(port, socket);
  }
  for (const row of rows) {
    const port = Number(row.port);
    bind(port, row.ssl, row.domain);
    if (port === 80 && site.spec?.certificate_id) bind(443, true, row.domain);
  }
  const targets = [...sockets]
    .sort(([a], [b]) => a - b)
    .map(([port, { ssl, names }]) => ({
      port,
      ssl,
      label: (ssl ? 'HTTPS ' : 'HTTP ') + port,
      addresses: [...names].map((domain) => {
        const suffix = port === 80 || port === 443 ? '' : ':' + port;
        const url = (ssl ? 'https://' : 'http://') + domain + suffix + '/';
        return { domain, url };
      }),
    }));
  const primary = targets.filter((target) =>
    sockets.get(target.port)?.names.has(site.primary_domain),
  );
  const preferred =
    primary.find((target) => target.port === 443) ??
    primary.find((target) => target.ssl) ??
    primary[0] ??
    targets[0];
  const protocol = targets.some((target) => target.ssl)
    ? targets.some((target) => !target.ssl)
      ? 'HTTP / HTTPS'
      : 'HTTPS'
    : 'HTTP';
  return {
    url: preferred.addresses.find(({ domain }) => domain === site.primary_domain)?.url,
    preferred,
    targets,
    protocol,
    ports: targets.map((target) => target.label).join(' · '),
  };
}
