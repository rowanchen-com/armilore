import { useEffect, useState } from 'react';
import { canonicalIp } from '@/lib/network';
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
    website: !!cert.sites.length,
    panel: cert.bound_panel,
    acme: cert.bound_acme,
    unused: !cert.sites.length && !cert.bound_panel && !cert.bound_acme,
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
  return cert.source === 'acme' && cert.staging;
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
