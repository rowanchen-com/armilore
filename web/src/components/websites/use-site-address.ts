import { useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { SITE_DOMAIN_LIMIT } from './domain-values';
import { enginePorts, initialBindings, inspectBindings, type BindingRow } from './site-bindings';
import { siteCertificate } from '@/components/certificates/certificate';
import type { CertItem, Website } from './types';

export function useSiteAddress(
  certs: CertItem[],
  elapsed: number,
  editing?: Website,
  engine?: Pick<Website, 'http_port' | 'https_port' | 'bind_host'>,
) {
  const { t } = useI18n();
  const spec = editing?.spec;
  const ports = enginePorts(engine ?? editing);
  const bindHost = engine?.bind_host ?? editing?.bind_host ?? '0.0.0.0';
  const loopback = bindHost === '::1' || /^(?:::ffff:)?127\./i.test(bindHost);
  const fixedIpv6 = bindHost === '0.0.0.0' ? undefined : bindHost.includes(':');
  const [draft, changeRows] = useState(() => initialBindings(editing));
  // Only inferred ports follow a late inventory response or a different engine.
  const rows = draft.map((row) =>
    row.automaticPort ? { ...row, port: String(row.ssl ? ports.https : ports.http) } : row,
  );
  const [requestedPorts, setOpenPorts] = useState<number[]>([]);
  const [requestedHttps, requestHttps] = useState<number>();
  const openHttps = requestedHttps === ports.https;
  const setOpenHttps = (open: boolean) => requestHttps(open ? ports.https : undefined);
  const [standardHttps, setStandardHttps] = useState(!!spec?.certificate_id);
  const [requestedSource, setSource] = useState('');
  const [certificate, setCertificate] = useState(
    spec?.certificate_id ? String(spec.certificate_id) : 'auto',
  );
  const [redirect, setRedirect] = useState(Boolean(spec?.force_https));
  const { primary, aliases, bindings, issues } = inspectBindings(rows, ports);
  const requiresIpv6 = bindings.some((b) => b.domain.startsWith('['));
  const openPorts = requestedPorts.filter((port) => bindings.some((b) => b.port === port));
  const hasStandard = rows.some((r, i) => (!i || r.domain.trim()) && Number(r.port) === ports.http);
  const https = (standardHttps && hasStandard) || bindings.some((b) => b.ssl);
  const hasHttp = bindings.some((b) => !b.ssl);
  const locked = bindings.some((b) => b.port === ports.https);
  const automaticHttps = https && bindings.some((b) => b.port === ports.http) && !locked;

  function setRows(next: BindingRow[]) {
    const standard = next.some((r, i) => (!i || r.domain.trim()) && Number(r.port) === ports.http);
    const tls = next.some((r) => r.domain.trim() && r.ssl);
    // A change to one row must not silently upgrade unrelated ports.
    const moveTls =
      standardHttps &&
      hasStandard &&
      !standard &&
      !tls &&
      rows.length === 1 &&
      next.length === 1 &&
      next[0].domain === rows[0].domain;
    changeRows(moveTls ? [{ ...next[0], ssl: true }] : next);
    if (!standard || !(standardHttps || tls) || next.some((r) => Number(r.port) === ports.https))
      setOpenHttps(false);
    setOpenPorts((prev) =>
      prev.filter((port) => next.some((r) => r.domain.trim() && Number(r.port) === port)),
    );
    if (!standard) setStandardHttps(false);
  }
  function setHttps(enabled: boolean) {
    setStandardHttps(enabled && hasStandard);
    if (!enabled) setOpenHttps(false);
    if (!enabled || !hasStandard)
      changeRows(rows.map((r) => ({ ...r, ssl: enabled && Number(r.port) !== ports.http })));
  }
  const sources = new Map<string, string>();
  const sourceKey = (c: CertItem) => (c.acme_account ? String(c.acme_account.id) : c.source);
  for (const c of certs) {
    const account = c.acme_account;
    const key = sourceKey(c);
    const label = account
      ? account.name + ' · ' + account.provider
      : c.source === 'manual'
        ? t('web.certManual')
        : c.source === 'self_signed'
          ? t('cert.selfSigned')
          : 'ACME';
    sources.set(key, label);
  }
  const source = sources.size > 1 && sources.has(requestedSource) ? requestedSource : '';
  const filtered = source ? certs.filter((c) => sourceKey(c) === source) : certs;
  function selectSource(value: string) {
    setSource(value);
    setCertificate(value === 'self_signed' ? '' : 'auto');
  }
  const selection = siteCertificate(filtered, elapsed, primary, aliases, https ? certificate : '');
  return {
    primary,
    bindHost,
    loopback,
    ipv6: (requested: boolean) => fixedIpv6 ?? (requested || requiresIpv6),
    ipv6Locked: fixedIpv6 !== undefined || requiresIpv6,
    openPorts: loopback
      ? []
      : automaticHttps && openHttps
        ? [...openPorts, ports.https]
        : openPorts,
    names: {
      ports,
      rows,
      setRows,
      issues,
      openPorts,
      setOpenPorts,
      https,
      automaticHttps,
      openHttps,
      setOpenHttps,
    },
    tls: {
      httpsPort: ports.https,
      source,
      sources,
      selectSource,
      selection: {
        ...selection,
        certificateBlocked: selection.certificateBlocked || (https && !certificate),
      },
      certificate,
      setCertificate,
      https,
      setHttps,
      redirect,
      setRedirect,
      locked,
      hasHttp,
    },
    valid:
      !!primary &&
      rows.length <= SITE_DOMAIN_LIMIT &&
      !issues.some(Boolean) &&
      (!https || !!certificate) &&
      !selection.certificateBlocked,
    confirmStaging: selection.staging
      ? { title: t('cert.staging'), description: t('cert.stagingHint'), destructive: true }
      : undefined,
    spec: {
      aliases,
      bindings,
      certificate_id: selection.current?.c.id,
      force_https: !!selection.current && hasHttp && redirect,
    },
  };
}
