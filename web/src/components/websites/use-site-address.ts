import { useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { domainValues, SITE_DOMAIN_LIMIT } from './domain-values';
import { siteCertificate } from './certificate';
import type { CertItem, Website } from './types';

export function useSiteAddress(certs: CertItem[], elapsed: number, editing?: Website) {
  const { t } = useI18n();
  const spec = editing?.spec;
  const [domain, setDomain] = useState(editing?.primary_domain || '');
  const [aliasValues, setAliasValues] = useState<string[]>(spec?.aliases ?? []);
  const [certificate, setCertificate] = useState(
    spec?.certificate_id ? String(spec.certificate_id) : '',
  );
  const [redirect, setRedirect] = useState(Boolean(spec?.force_https));
  const { names, issues, valid } = domainValues([domain, ...aliasValues], 'site');
  const [primary, ...aliases] = names;
  const aliasList = aliases.filter(Boolean);
  const selection = siteCertificate(certs, elapsed, primary, aliasList, certificate);
  return {
    primary,
    names: {
      domain,
      setDomain,
      aliasValues,
      setAliasValues,
      issues,
    },
    tls: { selection, certificate, setCertificate, redirect, setRedirect },
    valid:
      !!primary && issues.length <= SITE_DOMAIN_LIMIT && valid && !selection.certificateBlocked,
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
