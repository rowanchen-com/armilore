import type { ProjectHealth } from '@/lib/daemon-types';
import type { SiteRedirect } from './redirects';

type ApplyStatus = 'draft' | 'applied' | 'error';

export interface ProxyRule {
  group?: string;
  sni?: string;
  response_headers?: CustomHeader[];
  substitutions?: { from: string; to: string }[];
  cache_key?: string;
  cache_epoch?: number;
  path: string;
  upstream: string;
  host_header?: string;
  websocket?: boolean;
  cache_seconds?: number;
  proxy_cache_seconds?: number;
  request_headers?: CustomHeader[];
}

interface HotlinkConfig {
  reject_code?: number;
  skip_log?: boolean;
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

interface CorsConfig {
  expose_headers?: string;
  max_age?: number;
  enabled: boolean;
  allow_origins: string;
  allow_methods: string;
  allow_headers: string;
  allow_credentials: boolean;
  preflight: boolean;
}

export interface RealIpConfig {
  enabled: boolean;
  trusted: string[];
  header: 'X-Forwarded-For' | 'X-Real-IP' | 'CF-Connecting-IP' | 'custom';
  custom_header: string;
  recursive: boolean;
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
  ciphers?: string;
  preload?: boolean;
  ocsp?: boolean;
  disable_http?: boolean;
  http2: boolean;
  http3?: boolean;
  hsts: boolean;
  hsts_subdomains?: boolean;
  tls_profile: 'modern' | 'intermediate' | 'tls12';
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
  bind_host?: string;
  http_port?: number;
  https_port?: number;
  favorite?: boolean;
  server_time: number;
  expires_at: number;
  group_id: number | null;
  revision: number;
  custom_config: boolean;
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

export interface SiteBinding {
  domain: string;
  port: number;
  ssl: boolean;
}

export interface StreamUpstream {
  strategy: 'primary' | 'backup' | 'down';
  server: string;
  weight: number;
  max_fails: number;
  fail_timeout: number;
  fail_timeout_unit: 's' | 'm' | 'h';
  max_conns: number;
}

export type StreamAlgorithm = 'default' | 'round_robin' | 'ip_hash' | 'least_conn';

export interface HttpUpstream {
  name: string;
  algorithm: Exclude<StreamAlgorithm, 'default'> | 'weighted';
  nodes: StreamUpstream[];
}

export interface SiteSpec {
  autoindex?: boolean;
  open_basedir?: boolean;
  upstreams?: HttpUpstream[];
  disable_access_log?: boolean;
  disable_error_log?: boolean;
  log_retention_days?: number;
  provider_install_id: number;
  bindings?: SiteBinding[];
  ipv6?: boolean;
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
  rewrite_content?: string;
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
  cors?: CorsConfig;
  real_ip?: RealIpConfig;
  ssl_policy?: SslPolicy;
  stream_ports?: number[];
  stream_udp?: boolean;
  stream_ipv6?: boolean;
  stream_algorithm?: StreamAlgorithm;
  stream_upstreams?: StreamUpstream[];
  deployment_target_key?: string;
  subsite_parent_id?: number;
  subsite_directory?: string;
}

export interface ApplyResponse {
  firewall_errors?: { port: number; error: string }[];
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

export type SiteAction = 'apply' | 'toggle';

export interface CertItem {
  ca_id?: number | null;
  id: number;
  name: string;
  source: 'manual' | 'self_signed' | 'acme';
  primary_domain: string;
  other_domains: string[];
  domains: string[];
  description: string;
  issuer: string;
  issuer_org: string;
  issuer_cn: string;
  issuer_dn: string;
  subject_cn: string;
  subject_org: string;
  key_algorithm: string;
  fingerprint: string;
  not_before: number;
  not_after: number;
  created_at: number;
  server_time: number;
  bound_panel: boolean;
  bound_acme: boolean;
  staging: boolean;
  acme_account?: { id: number; name: string; provider: string } | null;
  bound_sites: { id: number; name: string; domain: string; enabled: number }[];
  acme_order_id: number | null;
  challenge_type: string | null;
  account_name: string | null;
  dns_provider_name: string | null;
  auto_renew: boolean;
  order_status: string | null;
  last_error: string | null;
  last_task_id: number | null;
}
