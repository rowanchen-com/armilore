import type { MessageKey } from '@/lib/i18n';
import { canonicalIp, validDomain } from '@/lib/network';
import { normalizeCertificateName } from './certificate';

export const SITE_DOMAIN_LIMIT = 65;
export const ACME_DOMAIN_LIMIT = 32;

type Purpose = 'site' | 'acme' | 'certificate' | 'hotlink';

function validName(name: string, purpose: Purpose) {
  if (purpose === 'hotlink')
    return !['none', 'blocked', 'server_names'].includes(name) && /^[a-z0-9.*-]{1,253}$/.test(name);
  if (purpose === 'certificate' && (name.includes(':') || /^(?:\d+\.){3}\d+$/.test(name)))
    return !!canonicalIp(name);
  return validDomain(purpose === 'site' ? name : name.replace(/^\*\./, ''));
}

// Keep validation indexed by the visible rows, including empty optional inputs.
export function domainValues(values: string[], purpose: Purpose, bound: string[] = []) {
  const seen = new Set(bound.map(normalizeCertificateName));
  const names = values.map(normalizeCertificateName);
  const issues = names.map((name, i): MessageKey | undefined => {
    if (!values[i].trim()) return;
    if (!validName(name, purpose)) return 'siteBatch.domain';
    if (seen.has(name)) return 'web.aliasDuplicate';
    seen.add(name);
  });
  return { names, issues, valid: !issues.some(Boolean) };
}
