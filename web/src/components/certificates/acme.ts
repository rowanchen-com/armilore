import { useState } from 'react';
import type { Translate } from '@/lib/i18n';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from '@/components/websites/types';
import { missingNames } from './certificate';

export const ACME_PROVIDERS = ['letsencrypt', 'letsencrypt_staging', 'zerossl'] as const;

export const DNS_FIELDS = {
  cloudflare: { api_token: 'API Token', zone_id: 'Zone ID' },
  aliyun: { access_key_id: 'AccessKey ID', access_key_secret: 'AccessKey Secret' },
  dnspod: { secret_id: 'SecretId', secret_key: 'SecretKey' },
  huaweicloud: { access_key: 'Access Key ID (AK)', secret_key: 'Secret Access Key (SK)' },
  route53: {
    access_key_id: 'Access Key ID',
    secret_access_key: 'Secret Access Key',
    zone_id: 'Hosted Zone ID',
  },
  godaddy: { api_token: 'Personal Access Token (PAT)' },
} as const;
export type DnsProvider = keyof typeof DNS_FIELDS;

export function acmeProviderName(provider: string, t: Translate) {
  switch (provider) {
    case 'letsencrypt':
      return 'Let’s Encrypt · ' + t('acme.production');
    case 'letsencrypt_staging':
      return 'Let’s Encrypt · ' + t('acme.testEnvironment');
    case 'zerossl':
      return 'ZeroSSL (EAB)';
    case 'cloudflare':
      return 'Cloudflare';
    case 'aliyun':
      return t('acme.aliyun');
    case 'dnspod':
      return t('acme.dnspod');
    case 'huaweicloud':
      return t('acme.huaweicloud');
    case 'route53':
      return 'AWS Route 53';
    case 'godaddy':
      return 'GoDaddy';
    default:
      return provider;
  }
}

export interface AcmeAccount {
  id: number;
  name: string;
  email: string;
  provider: string;
  registered: boolean;
  created_at: number;
}

export interface AcmeDns {
  id: number;
  name: string;
  provider: DnsProvider;
  created_at: number;
}

export function validLead(days: string) {
  return /^\d+$/.test(days) && +days >= 7 && +days <= 60;
}

export function namesOf(site: Website) {
  return [site.primary_domain, ...(site.spec?.aliases ?? [])];
}

export function siteSelection(selected: Website[]) {
  return selected.map(({ id, revision, spec }) => ({
    id,
    revision,
    replace_certificate: spec?.certificate_id ?? null,
  }));
}

export function useDeployment(
  sites: Website[],
  staging: boolean,
  issued?: { certificate_id: number; domains: string[] },
) {
  const { t } = useI18n();
  // Freeze the reviewed website revision and old certificate while the dialog is open.
  const [candidates] = useState(() =>
    sites.filter(
      (site) =>
        site.enabled &&
        !!site.config_path &&
        !site.custom_config &&
        (!issued ||
          (site.spec?.certificate_id !== issued.certificate_id &&
            missingNames({ source: 'acme', domains: issued.domains }, namesOf(site)).length === 0)),
    ),
  );
  const [selected, setSelected] = useState<Website[]>([]);
  const replacements = selected.filter((s) => s.spec?.certificate_id);
  const confirmReplace =
    replacements.length || (staging && selected.length)
      ? {
          title: t(staging ? 'cert.staging' : 'acme.replaceTls'),
          description: [
            staging && t('cert.stagingHint'),
            !!replacements.length &&
              t('acme.replaceHint') + ' ' + replacements.map((s) => s.primary_domain).join(', '),
          ]
            .filter(Boolean)
            .join(' '),
        }
      : undefined;

  return { candidates, selected, setSelected, confirmReplace };
}
