import { useEffect, useState } from 'react';
import { canonicalIp } from '@/lib/network';
import { api, postAttachment } from '@/lib/api';
import type { Translate } from '@/lib/i18n';
import type { CertItem } from '@/components/websites/types';

export const certificateLabels = {
  valid: 'status.valid',
  expiring: 'cert.expiring',
  expired: 'status.expired',
  future: 'cert.future',
  unknown: 'cert.unknown',
} as const;
export const day = 86400;
export function describeCertificate(cert: CertItem, elapsed: number) {
  const now = cert.server_time + elapsed;
  const remaining = cert.not_after - now;
  const status: keyof typeof certificateLabels =
    cert.not_after <= 0
      ? 'unknown'
      : remaining <= 0
        ? 'expired'
        : cert.not_before > now
          ? 'future'
          : remaining <= 30 * day
            ? 'expiring'
            : 'valid';
  const uses = {
    website: !!cert.bound_sites.length,
    panel: cert.bound_panel,
    acme: cert.bound_acme,
    unused: !cert.bound_sites.length && !cert.bound_panel && !cert.bound_acme,
  };
  return { cert, status, remaining, uses };
}

export function useCertificateElapsed(loadedAt: number) {
  const [clock, setClock] = useState(loadedAt);

  // The server supplies the reference time. Advance it locally while this tab is open.
  useEffect(() => {
    function tick() {
      if (!document.hidden) setClock(Date.now());
    }
    const timer = window.setInterval(tick, 30000);
    const frame = window.requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return loadedAt ? Math.max(0, Math.floor((clock - loadedAt) / 1000)) : null;
}

export function isStaging(cert: CertItem) {
  return cert.staging;
}

export function primaryDomain(cert: CertItem) {
  return cert.primary_domain || cert.domains[0] || cert.name;
}

export function certificateMethod(
  t: Translate,
  source: CertItem['source'],
  challenge?: string | null,
) {
  if (source === 'manual') return t('cert.manual');
  if (source === 'self_signed') return t('cert.selfSigned');
  if (challenge === 'manual_dns01') return t('acme.manualDns');
  return challenge ? 'ACME (' + (challenge === 'dns01' ? 'DNS-01' : 'HTTP-01') + ')' : 'ACME';
}

export function daysLeft(t: Translate, remaining: number) {
  if (remaining <= 0) return t('status.expired');
  return remaining < day
    ? t('cert.lessThanDay')
    : t('cert.remaining', { days: Math.floor(remaining / day) });
}

export function canApplyPanel(cert: CertItem, elapsed: number) {
  const { status } = describeCertificate(cert, elapsed);
  return !cert.bound_panel && !isStaging(cert) && (status === 'valid' || status === 'expiring');
}

export async function applyPanel(id: number, fingerprint: string) {
  return api.post<{ applied: boolean }>(`/certificates/${id}/apply-panel`, { fingerprint });
}

export async function downloadCertificate(cert: CertItem, part?: 'cert' | 'key') {
  const suffix = part ? '?part=' + part : '';
  const response = await postAttachment(`/certificates/${cert.id}/download` + suffix);
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const archive = /filename="?([\w.-]+\.zip)"?/i.exec(disposition)?.[1];
  const file =
    part === 'cert'
      ? 'fullchain.pem'
      : part === 'key'
        ? 'privkey.pem'
        : (archive ?? primaryDomain(cert).replace(/[^\w.-]/g, '_') + '.zip');
  const link = document.createElement('a');
  link.download = file;
  link.href = URL.createObjectURL(await response.blob());
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function normalizeCertificateName(name: string) {
  return name.trim().toLowerCase().replace(/\.+$/, '');
}

function identity(value: string) {
  const name = normalizeCertificateName(value);
  return canonicalIp(name.replace(/^\[(.+)\]$/, '$1')) ?? name;
}

// Match exactly one leftmost DNS label. Wildcard bindings need the literal SAN,
// and IP literals match only their canonical address, never a wildcard.
export function missingNames(cert: Pick<CertItem, 'source' | 'domains'>, names: string[]) {
  const sans = new Set(cert.domains.map(identity));
  return names.map(normalizeCertificateName).filter((value) => {
    const name = identity(value);
    if (!name || sans.has(name)) return false;
    if (canonicalIp(name) || name.includes('*')) return true;
    const dot = name.indexOf('.');
    return dot <= 0 || !sans.has('*' + name.slice(dot));
  });
}

export function siteCertificate(
  certs: CertItem[],
  elapsed: number,
  domain: string,
  aliasList: string[],
  certificate: string,
) {
  const choices = certs.map((c) => {
    const { status } = describeCertificate(c, elapsed);
    const missing = missingNames(c, [domain, ...aliasList]);
    const invalid = status !== 'valid' && status !== 'expiring';
    const automatic =
      !!domain &&
      (c.source === 'acme' || c.source === 'manual') &&
      !isStaging(c) &&
      !invalid &&
      !missing.length;
    return { c, status, missing, invalid, automatic };
  });
  const current =
    certificate === 'auto'
      ? choices
          .filter((item) => item.automatic)
          .sort(
            (a, b) =>
              b.c.not_after - a.c.not_after ||
              a.c.domains.length - b.c.domains.length ||
              b.c.id - a.c.id,
          )[0]
      : choices.find(({ c }) => String(c.id) === certificate);
  const certificateBlocked =
    !!certificate && (!current || current.invalid || current.missing.length > 0);
  const staging = current && isStaging(current.c);

  return { choices, current, staging, certificateBlocked };
}
