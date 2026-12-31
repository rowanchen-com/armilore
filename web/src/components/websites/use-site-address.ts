import { useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { validDomain } from '@/lib/network';
import { normalizeCertificateName, siteCertificate } from './certificate';
import type { CertItem, Website } from './types';

export function useSiteAddress(certs: CertItem[], elapsed: number, editing?: Website) {
  const { t } = useI18n();
  const spec = editing?.spec;
  const [domain, setDomain] = useState(editing?.primary_domain || '');
  const [aliasValues, setAliasValues] = useState<string[]>(
    spec?.aliases?.length ? [...spec.aliases] : [''],
  );
  const [certificate, setCertificate] = useState(
    spec?.certificate_id ? String(spec.certificate_id) : '',
  );
  const [redirect, setRedirect] = useState(Boolean(spec?.force_https));
  const primary = normalizeCertificateName(domain);
  const aliasList = aliasValues
    .flatMap((value) => value.split(/[,\s，]+/))
    .filter(Boolean)
    .map(normalizeCertificateName);
  const selection = siteCertificate(certs, elapsed, primary, aliasList, certificate);
  const invalidDomain = !!domain.trim() && !validDomain(primary);
  const seen = new Set([primary]);
  let aliasError = '';
  if (aliasList.length > 64) {
    aliasError = t('web.aliasLimit');
  } else {
    for (const host of aliasList) {
      const valid = validDomain(host);
      if (!valid || seen.has(host)) {
        aliasError = t(valid ? 'web.aliasDuplicate' : 'siteBatch.domain') + ' ' + host;
        break;
      }
      seen.add(host);
    }
  }
  return {
    primary,
    names: {
      domain,
      setDomain,
      aliasValues,
      setAliasValues,
      invalidDomain,
      aliasError,
    },
    tls: { selection, certificate, setCertificate, redirect, setRedirect },
    valid: !!primary && !invalidDomain && !aliasError && !selection.certificateBlocked,
    confirmStaging: selection.staging
      ? { title: t('cert.staging'), description: t('cert.stagingHint'), destructive: true }
      : undefined,
    spec: {
      aliases: aliasList,
      certificate_id: certificate ? Number(certificate) : undefined,
      force_https: !!certificate && redirect,
    },
  };
}
