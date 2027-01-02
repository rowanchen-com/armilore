import { useState } from 'react';
import { api } from '@/lib/api';
import type { Translate } from '@/lib/i18n';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from '@/components/websites/types';
import { missingNames } from './certificate';

export const ACME_PROVIDERS = [
  'letsencrypt',
  'letsencrypt_staging',
  'zerossl',
  'google',
  'custom',
  'buypass',
] as const;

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
  namecheap: { api_user: 'API User', api_key: 'API Key', client_ip: 'Client IPv4', zone: 'Zone' },
  porkbun: { api_key: 'API Key', secret_api_key: 'Secret API Key', zone: 'Zone' },
  clouddns: { client_id: 'Client ID', email: 'Email', password: 'Password', zone: 'Zone' },
  baidu: { access_key: 'Access Key', secret_key: 'Secret Key', zone: 'Zone' },
  volcengine: { access_key: 'Access Key', secret_key: 'Secret Key', zone: 'Zone', zid: 'ZID' },
  powerdns: { endpoint: 'HTTPS API URL', api_key: 'API Key', server_id: 'Server ID', zone: 'Zone' },
  westcn: { username: 'Username', api_password: 'API Password', zone: 'Zone' },
  webhook: { endpoint: 'HTTPS URL', api_token: 'Bearer Token', zone: 'Zone' },
} as const;
export type DnsProvider = keyof typeof DNS_FIELDS;

export function acmeProviderName(provider: string, t: Translate) {
  switch (provider) {
    case 'letsencrypt':
      return 'Let’s Encrypt · ' + t('acme.production');
    case 'letsencrypt_staging':
      return 'Let’s Encrypt · ' + t('acme.testEnvironment');
    case 'google':
      return 'Google Trust Services (EAB)';
    case 'custom':
      return t('acme.custom');
    case 'buypass':
      return 'Buypass · ' + t('common.disabled');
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
    case 'namecheap':
      return 'Namecheap';
    case 'porkbun':
      return 'Porkbun';
    case 'clouddns':
      return 'CloudDNS';
    case 'baidu':
      return 'Baidu Cloud';
    case 'volcengine':
      return 'Volcengine';
    case 'powerdns':
      return 'PowerDNS';
    case 'westcn':
      return 'WestCN';
    case 'webhook':
      return 'HTTP Webhook';
    case 'godaddy':
      return 'GoDaddy';
    default:
      return provider;
  }
}

export interface AcmeOrder {
  records?: { name: string; value: string }[];
  options?: { key_type?: string };
  id: number;
  account_id: number;
  dns_provider_id: number;
  account_name: string;
  dns_provider_name: string;
  domains: string[];
  challenge_type: string;
  auto_renew: boolean;
  renew_before_days: number;
  next_renewal: number | null;
  status: string;
  last_error: string;
  not_after: number;
  last_attempt_at: number;
  last_task_id: number;
  task_id: number | null;
  certificate_id: number;
  staging: boolean;
  can_deploy: boolean;
  bound_sites: string[];
  bound_panel: boolean;
  pending_sites: string[];
}

export function running(order: AcmeOrder) {
  return order.status === 'issuing' || order.status === 'deploying';
}

export function saveRenewal(
  order: AcmeOrder,
  auto: boolean,
  days = order.renew_before_days,
  clearPending = false,
) {
  return api.put(`/acme/orders/${order.id}`, {
    auto_renew: auto,
    renew_before_days: days,
    previous_auto_renew: order.auto_renew,
    previous_days: order.renew_before_days,
    clear_pending: clearPending,
    last_task_id: order.last_task_id,
  });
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
        site.site_type !== 'stream' &&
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
