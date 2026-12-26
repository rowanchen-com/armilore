export type ApplyStatus = 'draft' | 'applied' | 'error';

export interface ProxyRule {
  path: string;
  upstream: string;
  host?: string;
  websocket?: boolean;
  cache_seconds?: number;
}

export interface HotlinkConfig {
  enabled: boolean;
  allow_empty: boolean;
  domains: string[];
  extensions?: string[];
}

export interface BasicAuthConfig {
  enabled: boolean;
  realm: string;
  username?: string;
  password?: string;
  configured?: boolean;
  path?: string;
}

export interface IpFilterConfig {
  mode: 'off' | 'allow' | 'deny';
  entries: string[];
}

export interface CustomHeader {
  name: string;
  value: string;
}

export interface SslPolicy {
  http2: boolean;
  hsts: boolean;
  hsts_subdomains: boolean;
  tls_profile: 'modern' | 'intermediate';
}

export interface Website {
  revision: number;
  custom_config: boolean;
  php_install_id?: number | null;
  php_socket_ready?: boolean | null;
  simulated: boolean;
  id: number;
  name: string;
  primary_domain: string;
  document_root: string;
  provider: string;
  site_type: string;
  enabled: boolean;
  remark: string;
  spec?: {
    deployment?: 'standalone' | 'system';
    aliases?: string[];
    proxy_pass?: string;
    php?: string;
    database?: { profile: string; name: string } | null;
    run_dir?: string;
    indexes?: string;
    rewrite?: string;
    certificate_id?: number;
    force_https?: boolean;
    root?: string;
    default_server?: boolean;
    client_max_body_size?: string;
    proxy_rules?: ProxyRule[];
    hotlink?: HotlinkConfig;
    basic_auth?: BasicAuthConfig;
    ip_filter?: IpFilterConfig;
    custom_headers?: CustomHeader[];
    ssl_policy?: SslPolicy;
  };
  apply_status: ApplyStatus;
  config_path: string;
  apply_error: string;
  applied_at: number;
}

export interface ApplyResponse {
  simulated: boolean;
  id: number;
  applied: boolean;
  apply_status: ApplyStatus;
  apply_error: string;
  config_path: string;
  applied_at: number;
}

export interface ToggleResponse extends ApplyResponse {
  enabled: boolean;
}

export type SiteAction = 'apply' | 'toggle' | 'delete';

export interface SiteBusy {
  id: number;
  action: SiteAction;
}

export type WebsitesTab = 'sites' | 'certs' | 'acme';
export type CertSource = 'self_signed' | 'manual';

export interface CertItem {
  id: number;
  name: string;
  source: string;
  domains: string[];
  issuer: string;
  not_after: number;
  bound_panel: boolean;
}

/** A certificate counts as expiring once it has fewer than 30 days left. */
const CERT_EXPIRING_MS = 30 * 24 * 60 * 60 * 1000;

/** Status value for the certificate badge; `notAfter` is a Unix timestamp in seconds. */
export function certValidity(notAfter: number, now: number): 'valid' | 'expiring' | 'expired' {
  const expiresAt = notAfter * 1000;
  if (expiresAt <= now) return 'expired';
  return expiresAt - now < CERT_EXPIRING_MS ? 'expiring' : 'valid';
}
