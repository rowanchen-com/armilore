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
  const sockets = new Map(rows.map(({ port, ssl }) => [Number(port), ssl]));
  if (site.spec?.certificate_id && sockets.has(80)) sockets.set(443, true);
  const ports = [...sockets.keys()].sort((a, b) => a - b);
  const preferred = sockets.has(443)
    ? 443
    : (ports.find((p) => sockets.get(p)) ?? Number(rows[0].port));
  function address(domain: string, port: number) {
    const scheme = sockets.get(port) ? 'https://' : 'http://';
    const suffix = port === 80 || port === 443 ? '' : ':' + port;
    const host = domain + suffix;
    return { host, url: scheme + host + '/' };
  }
  const targets = ports.map((port) => ({
    port,
    label: (sockets.get(port) ? 'HTTPS ' : 'HTTP ') + port,
  }));
  return {
    ...address(site.primary_domain, preferred),
    preferred,
    targets,
    address,
    ports: targets.map((target) => target.label).join(' · '),
  };
}
