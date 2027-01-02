import type { MessageKey } from '@/lib/i18n';
import { canonicalIp, validDomain } from '@/lib/network';
import { normalizeCertificateName } from '@/components/certificates/certificate';

export const SITE_DOMAIN_LIMIT = 65;
export const ACME_DOMAIN_LIMIT = 32;

type Purpose = 'site' | 'acme' | 'certificate' | 'hotlink';

export function siteName(raw: string) {
  const name = normalizeCertificateName(raw);
  const ip = canonicalIp(name.replace(/^\[(.+)\]$/, '$1'));
  if (ip?.includes(':')) return '[' + ip + ']';
  const prefix = name.startsWith('*.') ? '*.' : '';
  const suffix = name.endsWith('.*') ? '.*' : '';
  const dns = name.slice(prefix.length, name.length - suffix.length);
  if (!/[\u0080-\uffff]/.test(dns) || /[^a-z0-9.\-\u0080-\uffff]/.test(dns)) return name;
  const url = URL.parse('http://' + dns);
  if (!url || url.port || url.pathname !== '/' || url.search || url.hash) return name;
  return prefix + url.hostname.replace(/\.+$/, '') + suffix;
}

export function siteFolder(domain: string) {
  return domain.replace(/[*:[\]]/g, '_');
}

function validName(name: string, purpose: Purpose) {
  if (purpose === 'hotlink')
    return !['none', 'blocked', 'server_names'].includes(name) && /^[a-z0-9.*-]{1,253}$/.test(name);
  if (purpose === 'certificate' && (name.includes(':') || /^(?:\d+\.){3}\d+$/.test(name)))
    return !!canonicalIp(name);
  if (purpose === 'site') {
    if (name.startsWith('[') && name.endsWith(']'))
      return !!canonicalIp(name.slice(1, -1))?.includes(':');
    const host = name.startsWith('*.') ? name.slice(2) : name.replace(/\.\*$/, '');
    if (/^(?:\d+\.){3}\d+$/.test(host)) return name === host && !!canonicalIp(host);
    return name.length <= 253 && validDomain(host);
  }
  return validDomain(name.replace(/^\*\./, ''));
}

// Keep validation indexed by the visible rows, including empty optional inputs.
export function domainValues(values: string[], purpose: Purpose, bound: string[] = []) {
  const normalize = purpose === 'site' ? siteName : normalizeCertificateName;
  const seen = new Set(bound.map(normalize));
  const names = values.map(normalize);
  const issues = names.map((name, i): MessageKey | undefined => {
    if (!values[i].trim()) return;
    if (!validName(name, purpose)) return 'siteBatch.domain';
    if (seen.has(name)) return 'web.aliasDuplicate';
    seen.add(name);
  });
  return { names, issues, valid: !issues.some(Boolean) };
}
