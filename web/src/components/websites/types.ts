import type { ProjectHealth } from '@/components/system/daemons/types';
import type { SiteRedirect } from './redirects';

type ApplyStatus = 'draft' | 'applied' | 'error';

export interface ProxyRule {
  path: string;
  upstream: string;
  host_header?: string;
  websocket?: boolean;
  cache_seconds?: number;
}

interface HotlinkConfig {
  enabled: boolean;
  allow_empty_referer: boolean;
  domains: string[];
  extensions?: string;
}

interface BasicAuthConfig {
  enabled: boolean;
  realm: string;
  username?: string;
  password?: string;
  configured?: boolean;
  path?: string;
}

interface IpFilterConfig {
  mode: 'none' | 'allow' | 'deny';
  entries: string[];
}

export interface CustomHeader {
  name: string;
  value: string;
}

export interface TrafficLimits {
  enabled: boolean;
  req_per_sec: number;
  burst: number;
  conn_limit: number;
  site_conn_limit: number;
  rate_kib: number;
}

export interface Maintenance {
  enabled: boolean;
  message: string;
  retry_minutes: number;
}

export interface PageCache {
  enabled: boolean;
  ttl_seconds: number;
  max_size_mb: number;
  paths: string[];
}

interface SslPolicy {
  http2: boolean;
  hsts: boolean;
  hsts_subdomains?: boolean;
  tls_profile: 'modern' | 'intermediate';
}

export interface SiteGroup {
  schedules: number;
  id: number;
  name: string;
  is_default: boolean;
  revision: number;
  count: number;
}

interface ProjectLink {
  name: string;
  id: string;
  port: number;
}

export interface Website {
  server_time: number;
  expires_at: number;
  group_id: number | null;
  revision: number;
  custom_config: boolean;
  php_package?: string | null;
  php_label?: string | null;
  php_install_id?: number | null;
  php_socket_ready?: boolean | null;
  php_pool?: string | null;
  certificate_fingerprint: string;
  id: number;
  name: string;
  primary_domain: string;
  document_root: string;
  backup_count?: number | null;
  provider: string;
  provider_name?: string | null;
  site_type: string;
  enabled: boolean;
  remark: string;
  spec?: SiteSpec;
  apply_status: ApplyStatus;
  config_path: string;
  apply_error: string;
  applied_at: number;
}

export interface SiteSpec {
  provider_install_id: number;
  aliases?: string[];
  proxy_pass?: string;
  project?: ProjectLink;
  previous_project?: ProjectLink;
  php?: string;
  fastcgi_pool?: string;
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
  redirects?: SiteRedirect[];
  maintenance?: Maintenance;
  hotlink?: HotlinkConfig;
  basic_auth?: BasicAuthConfig;
  ip_filter?: IpFilterConfig;
  rate_limit?: Partial<TrafficLimits>;
  page_cache?: PageCache;
  custom_headers?: CustomHeader[];
  ssl_policy?: SslPolicy;
}

export interface ApplyResponse {
  database_created?: boolean;
  account_failed?: boolean;
  id: number;
  applied: boolean;
  apply_status: ApplyStatus;
  apply_error: string;
  config_path: string;
  applied_at: number;
}

export interface SiteReview {
  health?: ProjectHealth[] | null;
  current: string;
  config_revision: string;
  manual: boolean;
  auth_changed: boolean;
  plan: {
    content: string;
    domains: string[];
    revision: string;
    path: string;
    enabled: boolean;
    cache_active: boolean;
  };
}

export interface ToggleResponse extends ApplyResponse {
  enabled: boolean;
}

type SiteAction = 'apply' | 'toggle' | 'delete';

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
  fingerprint: string;
  not_before: number;
  not_after: number;
  created_at: number;
  server_time: number;
  bound_panel: boolean;
  bound_acme: boolean;
  sites: { name: string; domain: string; enabled: number }[];
}
