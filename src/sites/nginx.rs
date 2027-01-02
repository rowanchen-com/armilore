//! Nginx site configs: validation of every value that is rendered into a config (domain,
//! site type, upstream, document root) and rendering of the managed `server` block.

use crate::sites::limits::RateLimitConfig;
use crate::sites::maintenance::Maintenance;
use crate::sites::page_cache::PageCache;
use crate::sites::presets::{
    self, BasicAuthConfig, CustomHeader, HotlinkConfig, IpFilterConfig, ProxyRule, SslPolicy,
};
use crate::sites::redirects::{self, Redirect};
use anyhow::{Result, bail, ensure};
use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};

pub(crate) mod listeners;

/// Every operation on a website uses one set of paths from the same deployment.
#[derive(Debug, Clone)]
pub struct NginxPaths {
    pub(crate) listeners: crate::catalog::web::Listeners,
    pub site_dir: PathBuf,
    pub instance_name: String,
    pub container_name: String,
    pub certificates: PathBuf,
    pub acme_webroot: PathBuf,
    pub auth_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub fastcgi_params: PathBuf,
    pub available: PathBuf,
    pub enabled: PathBuf,
    pub logs: PathBuf,
    pub conf: PathBuf,
}

impl NginxPaths {
    pub fn managed(root: &Path, provider: &crate::catalog::web::Provider) -> Result<Self> {
        let conf_root = provider
            .config
            .parent()
            .ok_or_else(|| anyhow::anyhow!("missing configuration directory"))?;
        let home = conf_root
            .parent()
            .ok_or_else(|| anyhow::anyhow!("missing web server prefix"))?;
        ensure!(
            home == root.join("docker/apps").join(&provider.instance_name)
                && provider.config == home.join("conf/nginx.conf")
                && provider.logs == home.join("logs")
                && !home.is_symlink()
                && !conf_root.is_symlink()
                && !provider.logs.is_symlink(),
            "invalid web server prefix"
        );
        let mut paths = Self::under(
            root,
            &provider.instance_name,
            &provider.container_name,
            provider.config.clone(),
            provider.logs.clone(),
        );
        paths.listeners = provider.listeners;
        paths.site_dir = provider.site_dir.clone();
        Ok(paths)
    }

    fn under(root: &Path, instance: &str, container: &str, conf: PathBuf, logs: PathBuf) -> Self {
        let conf_root = conf.parent().expect("configuration file has a parent");
        Self {
            listeners: Default::default(),
            site_dir: root.join("sites"),
            certificates: root.join("panel/cert/sites"),
            acme_webroot: crate::config::acme_webroot(root),
            auth_dir: root.join("docker/sites-runtime/auth"),
            cache_dir: root.join("docker/sites-runtime/cache"),
            fastcgi_params: conf_root.join("fastcgi_params"),
            available: conf_root.join("sites-available"),
            enabled: conf_root.join("sites-enabled"),
            logs,
            instance_name: instance.to_owned(),
            container_name: container.to_owned(),
            conf,
        }
    }

    pub fn present(&self) -> bool {
        self.conf.symlink_metadata().is_ok_and(|m| m.is_file())
            && [&self.enabled, &self.available]
                .iter()
                .all(|dir| dir.symlink_metadata().is_ok_and(|m| m.is_dir()))
    }
}

pub fn config_file_name(id: i64) -> String {
    format!("armilore-{id}.conf")
}

pub fn config_file_name_for(id: i64, site_type: &str) -> String {
    if site_type == "stream" {
        format!("armilore-{id}.stream")
    } else {
        config_file_name(id)
    }
}

/// Accept a normal ASCII hostname or IPv4 address. Returns the lower-cased
/// canonical form; rejects whitespace, shell metacharacters and empty labels.
pub fn normalize_domain(raw: &str) -> Result<String> {
    let domain = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    ensure!(!domain.is_empty(), "domain is required");
    ensure!(domain.len() <= 253, "domain is too long");
    for label in domain.split('.') {
        ensure!(
            !label.is_empty() && label.len() <= 63,
            "invalid domain label"
        );
        ensure!(
            label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "domain contains unsupported characters"
        );
        ensure!(
            !label.starts_with('-') && !label.ends_with('-'),
            "invalid domain label"
        );
    }
    Ok(domain)
}

/// Server names have a wider grammar than outbound hosts, redirect targets
/// or ACME identifiers. Keep that grammar local to website bindings.
pub(crate) fn normalize_site_domain(raw: &str) -> Result<String> {
    let raw = raw.trim();
    ensure!(
        !raw.chars().any(|c| c.is_whitespace() || c.is_control()),
        "invalid website host"
    );
    if raw.contains(':') {
        let ip = raw
            .strip_prefix('[')
            .and_then(|v| v.strip_suffix(']'))
            .unwrap_or(raw);
        let ip = ip
            .parse::<std::net::Ipv6Addr>()
            .map_err(|_| anyhow::anyhow!("invalid IPv6 address. Enter the port separately"))?;
        return Ok(url::Host::<String>::Ipv6(ip).to_string());
    }
    let name = raw.trim_end_matches('.');
    let (prefix, dns, suffix) = if let Some(zone) = name.strip_prefix("*.") {
        ("*.", zone, "")
    } else if let Some(zone) = name.strip_suffix(".*") {
        ("", zone, ".*")
    } else {
        ("", name, "")
    };
    let ascii = if dns.is_ascii() {
        normalize_domain(dns)?
    } else {
        ensure!(
            dns.chars()
                .all(|c| !c.is_ascii() || c.is_ascii_alphanumeric() || matches!(c, '.' | '-')),
            "invalid international domain"
        );
        let url::Host::Domain(domain) = url::Host::parse(dns)? else {
            bail!("expected a DNS name")
        };
        normalize_domain(&domain)?
    };
    if ascii.split('.').count() == 4 && ascii.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        ensure!(
            prefix.is_empty() && suffix.is_empty() && ascii.parse::<std::net::Ipv4Addr>().is_ok(),
            "invalid IPv4 address"
        );
    }
    let domain = format!("{prefix}{ascii}{suffix}");
    ensure!(domain.len() <= 253, "domain is too long");
    Ok(domain)
}

pub(crate) fn normalize_stream_name(raw: &str) -> Result<String> {
    let name = raw.trim().to_ascii_lowercase();
    ensure!(!name.is_empty(), "stream name is required");
    ensure!(name.len() <= 100, "stream name is too long");
    ensure!(
        name.bytes().all(|b| b.is_ascii_lowercase()
            || b.is_ascii_digit()
            || b == b'.'
            || b == b'_'
            || b == b'-'),
        "stream name contains unsupported characters"
    );
    ensure!(
        !name.starts_with('.') && !name.ends_with('.'),
        "invalid stream name"
    );
    Ok(name)
}

pub(crate) fn site_folder(domain: &str) -> String {
    domain.replace(['*', ':', '[', ']'], "_")
}

pub fn normalize_site_type(raw: &str) -> Result<String> {
    let value = raw.trim().to_ascii_lowercase();
    match value.as_str() {
        "static" | "proxy" | "php" | "stream" => Ok(value),
        _ => bail!("unsupported site type: {}", raw.trim()),
    }
}

pub fn normalize_stream_upstream(raw: &str) -> Result<String> {
    let value = raw.trim();
    ensure!(!value.is_empty(), "stream upstream is required");
    ensure!(value.len() <= 512, "stream upstream is too long");
    ensure!(
        !value.chars().any(|c| c.is_whitespace()
            || c.is_control()
            || matches!(c, ';' | '{' | '}' | '"' | '\'' | '\\' | '$' | '#' | '`')),
        "stream upstream contains unsupported characters"
    );
    let (host, port) = if let Some(rest) = value.strip_prefix('[') {
        let (host, port) = rest
            .split_once("]:")
            .ok_or_else(|| anyhow::anyhow!("stream upstream must be host:port"))?;
        (format!("[{host}]"), port)
    } else {
        let (host, port) = value
            .rsplit_once(':')
            .ok_or_else(|| anyhow::anyhow!("stream upstream must be host:port"))?;
        (host.to_ascii_lowercase(), port)
    };
    ensure!(
        !host.is_empty() && !port.is_empty(),
        "stream upstream must be host:port"
    );
    let port = port
        .parse::<u16>()
        .map_err(|_| anyhow::anyhow!("invalid stream upstream port"))?;
    ensure!(port > 0, "stream upstream port must be between 1 and 65535");
    if host.starts_with('[') {
        ensure!(
            host.ends_with(']')
                && host[1..host.len() - 1]
                    .parse::<std::net::Ipv6Addr>()
                    .is_ok(),
            "invalid stream upstream IPv6 address"
        );
    } else {
        let valid = host.parse::<std::net::Ipv4Addr>().is_ok()
            || (host.len() <= 253
                && host.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                }));
        ensure!(valid, "invalid stream upstream host");
    }
    Ok(format!("{host}:{port}"))
}

#[derive(Debug, Clone, Default, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct StreamUpstream {
    pub server: String,
    pub strategy: String,
    #[serde(default = "default_stream_weight")]
    pub weight: u16,
    #[serde(default)]
    pub max_fails: u16,
    #[serde(default = "default_stream_fail_timeout")]
    pub fail_timeout: u32,
    #[serde(default = "default_stream_fail_timeout_unit")]
    pub fail_timeout_unit: String,
    #[serde(default)]
    pub max_conns: u32,
}

fn default_stream_weight() -> u16 {
    1
}

fn default_stream_fail_timeout() -> u32 {
    10
}

fn default_stream_fail_timeout_unit() -> String {
    "s".into()
}

fn default_stream_algorithm() -> String {
    "default".into()
}

impl StreamUpstream {
    fn validate(mut self) -> Result<Self> {
        self.server = normalize_stream_upstream(&self.server)?;
        ensure!(
            matches!(self.strategy.as_str(), "primary" | "backup" | "down"),
            "invalid stream node strategy"
        );
        ensure!(self.weight > 0, "stream upstream weight must be positive");
        ensure!(
            self.fail_timeout > 0 && self.fail_timeout <= 86400,
            "stream fail timeout is invalid"
        );
        ensure!(
            matches!(self.fail_timeout_unit.as_str(), "s" | "m" | "h"),
            "stream fail timeout unit is invalid"
        );
        Ok(self)
    }
}

/// Validate an Nginx proxy_pass target. The value is rendered verbatim into
/// the config, so control characters, quotes, braces, comments and variables
/// are rejected outright.
pub fn normalize_upstream(raw: &str) -> Result<String> {
    let value = raw.trim();
    ensure!(!value.is_empty(), "proxy_pass is required");
    ensure!(value.len() <= 2048, "proxy_pass is too long");
    let rest = value
        .strip_prefix("http://")
        .or_else(|| value.strip_prefix("https://"))
        .ok_or_else(|| anyhow::anyhow!("proxy_pass must start with http:// or https://"))?;
    ensure!(!rest.is_empty(), "proxy_pass has no host");
    ensure!(!rest.starts_with('/'), "proxy_pass has no host");
    ensure!(
        !value.chars().any(|c| c.is_whitespace()
            || c.is_control()
            || matches!(c, ';' | '{' | '}' | '"' | '\'' | '\\' | '$' | '#' | '`')),
        "proxy_pass contains unsupported characters"
    );
    let uri = value
        .parse::<hyper::Uri>()
        .map_err(|_| anyhow::anyhow!("invalid proxy URL"))?;
    ensure!(
        uri.authority().is_some_and(|a| !a.host().is_empty()
            && !a.as_str().contains('@')
            && (!a.as_str().contains(':')
                || a.host().ends_with(']') && a.as_str().ends_with(']')
                || a.port_u16().is_some_and(|port| port > 0))),
        "choose an HTTP(S) endpoint with a valid host and port and without credentials"
    );
    Ok(value.to_string())
}

pub(crate) fn uses_directory(kind: &str, root: Option<&str>) -> bool {
    matches!(kind, "static" | "php")
        || (kind == "proxy" && root.is_some_and(|path| !path.is_empty()))
}

pub fn resolve_docroot(spec_root: Option<&str>, default: &Path) -> Result<PathBuf> {
    let Some(raw) = spec_root else {
        return Ok(default.to_path_buf());
    };
    let raw = raw.trim();
    ensure!(!raw.is_empty(), "site root cannot be empty");
    ensure!(
        !raw.chars().any(|c| c.is_control()
            || c.is_whitespace()
            || matches!(c, ';' | '{' | '}' | '"' | '\'' | '\\' | '#' | '$' | '`')),
        "site root contains unsupported characters"
    );
    let path = PathBuf::from(raw);
    ensure!(path.is_absolute(), "site root must be an absolute path");
    ensure!(
        !path
            .components()
            .any(|part| matches!(part, Component::ParentDir)),
        "site root cannot contain .."
    );
    Ok(path)
}

pub struct NginxSiteRender<'a> {
    pub id: i64,
    pub domain: &'a str,
    pub site_type: &'a str,
    pub docroot: &'a Path,
    pub upstream: Option<&'a str>,
    pub paths: &'a NginxPaths,
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(default)]
pub struct CorsConfig {
    pub expose_headers: String,
    pub max_age: Option<u32>,
    pub enabled: bool,
    pub allow_origins: String,
    pub allow_methods: String,
    pub allow_headers: String,
    pub allow_credentials: bool,
    pub preflight: bool,
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(default)]
pub struct RealIpConfig {
    pub enabled: bool,
    pub trusted: Vec<String>,
    pub header: String,
    pub custom_header: String,
    pub recursive: bool,
}

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub struct SiteOptions {
    pub autoindex: bool,
    pub open_basedir: bool,
    pub upstreams: Vec<HttpUpstream>,
    pub disable_access_log: bool,
    pub disable_error_log: bool,
    pub log_retention_days: u16,
    pub aliases: Vec<String>,
    pub(crate) bindings: Vec<listeners::Binding>,
    #[serde(default)]
    pub ipv6: bool,
    pub default_404: bool,
    pub run_dir: String,
    pub indexes: String,
    pub php: String,
    /// Optional dedicated PHP-FPM pool created by the runtime package.
    #[serde(default)]
    pub fastcgi_pool: String,
    pub rewrite: String,
    pub rewrite_content: String,
    pub certificate_id: Option<i64>,
    pub force_https: bool,
    /// Populated by the engine adapter only when its shared HTTP map exists.
    #[serde(skip)]
    pub(crate) redirect_map: bool,
    pub default_server: bool,
    pub client_max_body_size: String,
    pub proxy_rules: Vec<ProxyRule>,
    pub redirects: Vec<Redirect>,
    pub maintenance: Maintenance,
    pub hotlink: HotlinkConfig,
    pub basic_auth: BasicAuthConfig,
    pub rate_limit: RateLimitConfig,
    pub(super) page_cache: PageCache,
    pub ip_filter: IpFilterConfig,
    pub custom_headers: Vec<CustomHeader>,
    pub cors: CorsConfig,
    pub real_ip: RealIpConfig,
    pub ssl_policy: SslPolicy,
    pub stream_ports: Vec<u16>,
    pub stream_udp: bool,
    pub stream_ipv6: bool,
    #[serde(default = "default_stream_algorithm")]
    pub stream_algorithm: String,
    pub stream_upstreams: Vec<StreamUpstream>,
}

fn valid_part(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.starts_with('.')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl SiteOptions {
    pub(super) fn proxy_cache_enabled(&self) -> bool {
        !self.maintenance.enabled && self.proxy_rules.iter().any(|r| r.proxy_cache_seconds > 0)
    }

    /// New sites, edits and clones persist the same normalized rules.
    pub fn for_save(spec: &mut serde_json::Value, domain: &str, kind: &str) -> Result<Self> {
        use serde_json::json;
        if let Some(object) = spec.as_object_mut() {
            if kind == "stream" {
                object.retain(|key, _| key.starts_with("stream_") || key == "provider_install_id");
            } else {
                object.retain(|key, _| !key.starts_with("stream_"));
                if kind != "php" {
                    object.remove("open_basedir");
                    object.remove("page_cache");
                    object.remove("fastcgi_pool");
                    object.remove("php");
                }
            }
        }
        let options = Self::parse(spec, domain, kind)?;
        if kind == "stream" {
            spec["stream_ports"] = json!(options.stream_ports);
            spec["stream_udp"] = json!(options.stream_udp);
            spec["stream_ipv6"] = json!(options.stream_ipv6);
            spec["stream_algorithm"] = json!(options.stream_algorithm);
            spec["stream_upstreams"] = json!(options.stream_upstreams);
            return Ok(options);
        }
        ensure!(
            options.ip_filter.mode == "none" || !options.ip_filter.entries.is_empty(),
            "an enabled IP filter requires at least one address"
        );
        spec["aliases"] = json!(options.aliases);
        if !options.bindings.is_empty() {
            spec["bindings"] = json!(options.bindings);
        }
        if kind != "proxy" {
            spec["indexes"] = json!(options.indexes);
        }
        spec["ipv6"] = json!(options.ipv6);
        spec["proxy_rules"] = json!(options.proxy_rules);
        spec["upstreams"] = json!(options.upstreams);
        spec["redirects"] = json!(options.redirects);
        spec["maintenance"] = json!(options.maintenance);
        spec["hotlink"] = json!(options.hotlink);
        spec["basic_auth"] = json!(options.basic_auth);
        spec["ip_filter"] = json!(options.ip_filter);
        spec["rate_limit"] = json!(options.rate_limit);
        if spec.get("page_cache").is_some() {
            spec["page_cache"] = json!(options.page_cache);
        }
        spec["custom_headers"] = json!(options.custom_headers);
        if options.cors.enabled {
            spec["cors"] = json!(options.cors);
        } else if let Some(object) = spec.as_object_mut() {
            object.remove("cors");
        }
        if options.real_ip.enabled {
            spec["real_ip"] = json!(options.real_ip);
        } else if let Some(object) = spec.as_object_mut() {
            object.remove("real_ip");
        }
        spec["ssl_policy"] = json!(options.ssl_policy);
        spec["client_max_body_size"] = json!(options.client_max_body_size);
        spec["default_server"] = json!(options.default_server);
        Ok(options)
    }

    pub fn parse(spec: &serde_json::Value, domain: &str, kind: &str) -> Result<Self> {
        let mut opts: Self = serde_json::from_value(spec.clone())?;
        if kind == "stream" {
            ensure!(
                !opts.stream_ports.is_empty() && opts.stream_ports.len() <= 64,
                "select between 1 and 64 stream ports"
            );
            let mut ports = std::collections::BTreeSet::new();
            for port in &opts.stream_ports {
                ensure!(
                    *port > 0 && ports.insert(*port),
                    "stream ports must be unique values between 1 and 65535"
                );
            }
            ensure!(
                matches!(
                    opts.stream_algorithm.as_str(),
                    "default" | "round_robin" | "ip_hash" | "least_conn"
                ),
                "invalid stream load-balancing algorithm"
            );
            ensure!(
                !opts.stream_upstreams.is_empty() && opts.stream_upstreams.len() <= 64,
                "add between 1 and 64 stream upstreams"
            );
            opts.stream_upstreams = opts
                .stream_upstreams
                .into_iter()
                .map(StreamUpstream::validate)
                .collect::<Result<Vec<_>>>()?;
            ensure!(
                opts.stream_upstreams
                    .iter()
                    .any(|s| s.strategy == "primary"),
                "enable at least one primary upstream"
            );
            ensure!(
                opts.stream_algorithm != "ip_hash"
                    || opts.stream_upstreams.iter().all(|s| s.strategy != "backup"),
                "backup nodes are unavailable with IP hash"
            );
            ensure!(
                opts.aliases.is_empty(),
                "stream sites do not use domain aliases"
            );
            ensure!(
                opts.bindings.is_empty(),
                "stream sites do not use HTTP bindings"
            );
            ensure!(
                opts.certificate_id.is_none() && !opts.force_https,
                "stream sites do not use HTTP certificates"
            );
            return Ok(opts);
        }
        if kind != "php" {
            ensure!(
                opts.fastcgi_pool.is_empty(),
                "FastCGI pool requires a PHP website"
            );
        } else if !opts.fastcgi_pool.is_empty() {
            ensure!(
                crate::catalog::fastcgi::valid_pool_name(&opts.fastcgi_pool),
                "invalid FastCGI pool name"
            );
        }
        ensure!(
            !opts.force_https || opts.certificate_id.is_some(),
            "select a certificate to enable HTTPS redirect"
        );
        ensure!(
            opts.certificate_id.is_none_or(|id| id > 0),
            "invalid certificate ID"
        );
        ensure!(opts.aliases.len() <= 64, "too many aliases");
        let mut names = std::collections::HashSet::from([domain.to_owned()]);
        for alias in &mut opts.aliases {
            *alias = normalize_site_domain(alias)?;
            ensure!(names.insert(alias.clone()), "duplicate domain: {alias}");
        }
        if names.iter().any(|name| name.starts_with('[')) {
            opts.ipv6 = true;
        }
        ensure!(
            opts.certificate_id.is_none() || !names.iter().any(|name| name.ends_with(".*")),
            "HTTPS cannot cover a wildcard top-level domain"
        );
        listeners::validate(&mut opts, domain, spec["provider_install_id"].is_i64())?;
        redirects::validate(&mut opts.redirects, domain, &opts.aliases)?;
        opts.maintenance.validate()?;
        if kind != "proxy" {
            ensure!(
                opts.run_dir.is_empty()
                    || (opts.run_dir.len() <= 512 && opts.run_dir.split('/').all(valid_part)),
                "invalid relative run directory"
            );
            if opts.indexes.trim().is_empty() {
                opts.indexes = if kind == "php" {
                    "index.php index.html index.htm default.php default.htm default.html"
                } else {
                    "index.html index.htm default.htm default.html"
                }
                .into();
            }
            ensure!(
                opts.indexes.len() <= 512 && opts.indexes.split_whitespace().all(valid_part),
                "invalid index file name"
            );
            opts.indexes = opts
                .indexes
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            presets::rewrite_snippet(kind, &opts.rewrite)?;
            if !opts.rewrite_content.is_empty() {
                presets::validate_rewrite(&opts.rewrite_content)?;
            }
        }
        opts.client_max_body_size =
            presets::validate_client_max_body_size(&opts.client_max_body_size)?;
        ensure!(
            opts.log_retention_days <= 365,
            "log retention exceeds 365 days"
        );
        ensure!(
            !opts.open_basedir || kind == "php",
            "open_basedir requires FastCGI"
        );
        HttpUpstream::validate_all(&mut opts.upstreams)?;
        ensure!(opts.proxy_rules.len() <= 32, "too many proxy rules");
        let mut validated_rules = Vec::with_capacity(opts.proxy_rules.len());
        let mut seen_paths = std::collections::HashSet::new();
        for rule in &opts.proxy_rules {
            let v = presets::validate_proxy_rule(rule, normalize_upstream)?;
            if !v.group.is_empty() {
                ensure!(
                    opts.upstreams.iter().any(|u| u.name == v.group)
                        && v.upstream
                            .split_once("://")
                            .is_some_and(|(_, host)| host == v.group),
                    "invalid or missing upstream group"
                );
            }
            ensure!(
                seen_paths.insert(v.path.clone()),
                "duplicate proxy rule path: {}",
                v.path
            );
            validated_rules.push(v);
        }
        opts.proxy_rules = validated_rules;
        opts.hotlink = presets::validate_hotlink(&opts.hotlink)?;
        opts.basic_auth = presets::validate_basic_auth(&opts.basic_auth)?;
        opts.ip_filter = presets::validate_ip_filter(&opts.ip_filter)?;
        opts.rate_limit.validate()?;
        opts.custom_headers = presets::validate_custom_headers(&opts.custom_headers)?;
        opts.cors = opts.cors.validate()?;
        if opts.cors.enabled {
            ensure!(
                !opts
                    .custom_headers
                    .iter()
                    .any(|h| h.name.to_ascii_lowercase().starts_with("access-control-")),
                "manage Access-Control headers in the CORS settings"
            );
        }
        opts.real_ip = opts.real_ip.validate()?;
        opts.page_cache.validate()?;
        if opts.page_cache.enabled {
            ensure!(kind == "php", "page caching requires a PHP website");
            ensure!(
                !opts
                    .custom_headers
                    .iter()
                    .any(|header| header.name.eq_ignore_ascii_case("X-Armilore-Cache")),
                "X-Armilore-Cache is reserved for page cache status"
            );
        }
        let ssl = &opts.ssl_policy;
        ensure!(
            ssl.tls_profile != "tls12" || !ssl.http3,
            "HTTP/3 requires TLS 1.3"
        );
        ensure!(
            ssl.ciphers.len() <= 1024
                && ssl
                    .ciphers
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b":+!_-@=.".contains(&b)),
            "invalid cipher list"
        );
        ensure!(
            !ssl.disable_http || (opts.certificate_id.is_some() && !opts.force_https),
            "HTTP rejection requires TLS without redirects"
        );
        ensure!(
            !ssl.preload || (ssl.hsts && ssl.hsts_subdomains && opts.force_https),
            "HSTS preload requires redirects and subdomains"
        );
        if !matches!(
            opts.ssl_policy.tls_profile.as_str(),
            "modern" | "intermediate" | "tls12"
        ) {
            opts.ssl_policy.tls_profile = "intermediate".into();
        }
        Ok(opts)
    }
}

mod cors;
mod upstream;
use upstream::HttpUpstream;

impl RealIpConfig {
    fn validate(mut self) -> Result<Self> {
        if !self.enabled {
            return Ok(Self::default());
        }
        ensure!(
            self.trusted.len() <= 256,
            "too many trusted proxy addresses"
        );
        self.trusted = self
            .trusted
            .iter()
            .map(|raw| raw.trim())
            .filter(|value| !value.is_empty())
            .map(|value| {
                let range = value.parse::<crate::ops::ip::IpRange>()?;
                ensure!(
                    range.prefix != Some(0),
                    "trusted proxies must not include every address"
                );
                Ok(range.to_string())
            })
            .collect::<Result<Vec<_>>>()?;
        ensure!(
            !self.trusted.is_empty(),
            "trusted proxy addresses are required"
        );
        self.header = self.header.trim().to_string();
        self.custom_header = self.custom_header.trim().to_string();
        ensure!(
            matches!(
                self.header.as_str(),
                "X-Forwarded-For" | "X-Real-IP" | "CF-Connecting-IP" | "custom"
            ),
            "invalid real IP header"
        );
        if self.header == "custom" {
            ensure!(
                !self.custom_header.is_empty()
                    && self.custom_header.len() <= 64
                    && self
                        .custom_header
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                "invalid custom real IP header"
            );
        } else {
            self.custom_header.clear();
        }
        Ok(self)
    }

    fn render(&self, out: &mut String) {
        if !self.enabled {
            return;
        }
        for trusted in &self.trusted {
            writeln!(out, "    set_real_ip_from {trusted};").unwrap();
        }
        let header = if self.header == "custom" {
            self.custom_header.as_str()
        } else {
            self.header.as_str()
        };
        writeln!(out, "    real_ip_header {header};").unwrap();
        writeln!(
            out,
            "    real_ip_recursive {};",
            if self.recursive { "on" } else { "off" }
        )
        .unwrap();
    }
}

#[cfg(test)]
fn render_nginx_site(site: &NginxSiteRender<'_>) -> Result<String> {
    let opts = SiteOptions::parse(&serde_json::json!({}), site.domain, site.site_type)?;
    render_site(site, &opts, None)
}

const CHALLENGE_EXCEPTION: &str =
    r"    if ($uri ~ ^/\.well-known/acme-challenge/[a-zA-Z0-9_-]+$) { break; }";

// FPM also recognizes this path on its primary socket when PATH_INFO is enabled.
pub(super) const FPM_STATUS_GUARD: &str =
    "        if ($armilore_path_info = /status) { return 404; }\n";

pub fn render_site(
    site: &NginxSiteRender<'_>,
    opts: &SiteOptions,
    socket: Option<&Path>,
) -> Result<String> {
    let site_type = normalize_site_type(site.site_type)?;
    let domain = if site_type == "stream" {
        normalize_stream_name(site.domain)?
    } else {
        normalize_site_domain(site.domain)?
    };
    if site_type == "stream" {
        let mut out = String::new();
        writeln!(
            out,
            "# Managed by Armilore. site_id={}; stream={domain}",
            site.id
        )
        .unwrap();
        writeln!(
            out,
            "# Do not edit this file directly; changes are overwritten on apply."
        )
        .unwrap();
        writeln!(out, "upstream armilore_stream_{} {{", site.id).unwrap();
        match opts.stream_algorithm.as_str() {
            "least_conn" => writeln!(out, "    least_conn;").unwrap(),
            "ip_hash" => writeln!(out, "    hash $remote_addr consistent;").unwrap(),
            _ => {}
        }
        for upstream in &opts.stream_upstreams {
            let strategy = match upstream.strategy.as_str() {
                "backup" => " backup",
                "down" => " down",
                _ => "",
            };
            let max_conns = if upstream.max_conns > 0 {
                format!(" max_conns={}", upstream.max_conns)
            } else {
                String::new()
            };
            writeln!(
                out,
                "    server {} weight={} max_fails={} fail_timeout={}{}{}{strategy};",
                upstream.server,
                upstream.weight,
                upstream.max_fails,
                upstream.fail_timeout,
                upstream.fail_timeout_unit,
                max_conns
            )
            .unwrap();
        }
        writeln!(out, "}}").unwrap();
        let access = site.paths.logs.join(format!("site-{}.access.log", site.id));
        let error = site.paths.logs.join(format!("site-{}.error.log", site.id));
        writeln!(out, "log_format armilore_stream_{} '$remote_addr [$time_local] $protocol $status $bytes_sent $bytes_received $session_time';", site.id).unwrap();
        for port in &opts.stream_ports {
            let udp = if opts.stream_udp { " udp" } else { "" };
            writeln!(out, "server {{").unwrap();
            writeln!(out, "    listen {port}{udp};").unwrap();
            if opts.stream_ipv6 {
                writeln!(out, "    listen [::]:{port}{udp};").unwrap();
            }
            writeln!(
                out,
                "    access_log {} armilore_stream_{};",
                access.display(),
                site.id
            )
            .unwrap();
            writeln!(out, "    error_log {} warn;", error.display()).unwrap();
            writeln!(out, "    proxy_pass armilore_stream_{};", site.id).unwrap();
            writeln!(out, "    proxy_connect_timeout 5s;").unwrap();
            writeln!(out, "    proxy_timeout 1h;").unwrap();
            writeln!(out, "}}").unwrap();
        }
        return Ok(out);
    }
    let docroot = site.docroot.to_string_lossy();
    ensure!(
        !docroot.chars().any(|c| c.is_control()
            || c.is_whitespace()
            || matches!(c, ';' | '{' | '}' | '"' | '\'' | '\\' | '#' | '$' | '`')),
        "site root contains unsupported characters"
    );
    let access_log = site.paths.logs.join(format!("site-{}.access.log", site.id));
    let error_log = site.paths.logs.join(format!("site-{}.error.log", site.id));
    let mut out = String::new();
    writeln!(
        out,
        "# Managed by Armilore. site_id={}; domain={domain}",
        site.id
    )
    .unwrap();
    writeln!(
        out,
        "# Do not edit this file directly; changes are overwritten on apply."
    )
    .unwrap();
    let ports = listeners::Plan::for_engine(opts, site.paths.listeners)?;
    let htpasswd_path = site
        .paths
        .auth_dir
        .join(format!("site-{}.htpasswd", site.id));
    let maintenance = opts.maintenance.enabled;
    let page_cache = opts.active_cache(&site_type);
    if let Some(cache) = page_cache {
        cache.render_zone(&mut out, site.id, site.paths)?;
    }
    if !maintenance {
        for group in &opts.upstreams {
            group.render(&mut out, site.id);
        }
        if opts.proxy_cache_enabled() {
            let id = site.id;
            let dir = site.paths.cache_dir.join(format!("proxy-{id}"));
            writeln!(out,"proxy_cache_path \"{}\" levels=1:2 keys_zone=armilore_proxy_{id}:2m inactive=60m max_size=128m use_temp_path=off;",dir.display()).unwrap();
            writeln!(out,"map \"$request_method:$http_authorization:$http_cookie:$http_upgrade:$args:$http_range\" $armilore_proxy_skip_{id} {{").unwrap();
            writeln!(
                out,
                "    default 1;\n    \"GET:::::\" 0;\n    \"HEAD:::::\" 0;\n}}"
            )
            .unwrap();
        }
        opts.cors.render_maps(&mut out, site.id);
        opts.rate_limit.render_zones(&mut out, site.id);
        presets::render_hotlink_map(&mut out, site.id, &opts.hotlink);
        if opts.hotlink.enabled && opts.hotlink.skip_log {
            writeln!(
                out,
                "map $armilore_hotlink_s{0} $armilore_log_s{0} {{ default 1; 1 0; }}",
                site.id
            )
            .unwrap();
        }
        presets::render_basic_auth_maps(&mut out, site.id, &htpasswd_path, &opts.basic_auth);
    }
    let bound = ports.render_bindings(&mut out, site.id, opts)?;
    writeln!(out, "server {{").unwrap();
    ports.render(&mut out, opts, false);
    let names = std::iter::once(domain.as_str())
        .chain(opts.aliases.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    writeln!(out, "    server_name {names};").unwrap();
    if bound {
        writeln!(
            out,
            "    if ($armilore_binding_{} = deny) {{ return 421; }}",
            site.id
        )
        .unwrap();
    }
    let mut hsts = None;
    if let Some(id) = opts.certificate_id {
        let cert = site.paths.certificates.join(format!("site-{id}"));
        ports.render(&mut out, opts, true);
        if opts.ssl_policy.http2 {
            writeln!(out, "    http2 on;").unwrap();
        }
        writeln!(out, "    ssl_certificate {}.pem;", cert.display()).unwrap();
        writeln!(out, "    ssl_certificate_key {}.key;", cert.display()).unwrap();
        let protocols = if opts.ssl_policy.tls_profile == "modern" {
            "TLSv1.3"
        } else if opts.ssl_policy.tls_profile == "tls12" {
            "TLSv1.2"
        } else {
            "TLSv1.2 TLSv1.3"
        };
        writeln!(out, "    ssl_protocols {protocols};").unwrap();
        writeln!(out, "    ssl_prefer_server_ciphers off;").unwrap();
        if !opts.ssl_policy.ciphers.is_empty() {
            writeln!(out, "    ssl_ciphers {};", opts.ssl_policy.ciphers).unwrap();
        }
        if opts.ssl_policy.ocsp {
            writeln!(out,"    ssl_stapling on;\n    ssl_stapling_verify on;\n    ssl_trusted_certificate {}.pem;",cert.display()).unwrap();
        }
        if opts.ssl_policy.hsts {
            let scope = if opts.ssl_policy.hsts_subdomains {
                "; includeSubDomains"
            } else {
                ""
            };
            let preload = if opts.ssl_policy.preload {
                "; preload"
            } else {
                ""
            };
            let value = format!("max-age=31536000{scope}{preload}");
            writeln!(
                out,
                "    add_header Strict-Transport-Security \"{value}\" always;"
            )
            .unwrap();
            hsts = Some(value);
        }
    }
    writeln!(out, "    server_tokens off;").unwrap();
    opts.real_ip.render(&mut out);
    if page_cache.is_some() {
        // A location-level add_header would override inherited HSTS and security headers.
        writeln!(
            out,
            "    add_header X-Armilore-Cache $upstream_cache_status always;"
        )
        .unwrap();
    }
    if opts.disable_access_log {
        writeln!(out, "    access_log off;").unwrap();
    } else if !maintenance && opts.hotlink.enabled && opts.hotlink.skip_log {
        writeln!(
            out,
            "    access_log {} combined if=$armilore_log_s{};",
            access_log.display(),
            site.id
        )
        .unwrap();
    } else {
        writeln!(out, "    access_log {};", access_log.display()).unwrap();
    }
    if opts.disable_error_log {
        writeln!(out, "    error_log /dev/null emerg;").unwrap();
    } else {
        writeln!(out, "    error_log {} warn;", error_log.display()).unwrap();
    }
    if opts.log_retention_days > 0 {
        writeln!(
            out,
            "    # Daily log retention: {} days",
            opts.log_retention_days
        )
        .unwrap();
    }
    writeln!(
        out,
        "    client_max_body_size {};",
        if opts.client_max_body_size.is_empty() {
            "64m"
        } else {
            &opts.client_max_body_size
        }
    )
    .unwrap();
    writeln!(out).unwrap();
    if !maintenance {
        opts.rate_limit.render_server(&mut out, site.id);
        presets::render_server_basic_auth(&mut out, site.id, &htpasswd_path, &opts.basic_auth);
    }
    writeln!(out, "    location ^~ /.well-known/acme-challenge/ {{").unwrap();
    writeln!(out, "        root {};", site.paths.acme_webroot.display()).unwrap();
    writeln!(out, "        default_type \"text/plain\";").unwrap();
    if opts.rate_limit.enabled && opts.rate_limit.rate_kib > 0 {
        writeln!(out, "        limit_rate 0;").unwrap();
    }
    writeln!(out, "        auth_basic off;").unwrap();
    writeln!(out, "        allow all;").unwrap();
    writeln!(out, "    }}").unwrap();
    let force_https = opts.certificate_id.is_some() && opts.force_https;
    let preflight = !maintenance && opts.cors.enabled && opts.cors.preflight;
    if preflight
        || force_https
        || opts.ssl_policy.disable_http
        || (!maintenance && opts.redirects.iter().any(|rule| rule.enabled))
    {
        // Server rewrites run before location selection, including the ACME location.
        writeln!(out, "{CHALLENGE_EXCEPTION}").unwrap();
    }
    if opts.ssl_policy.disable_http {
        writeln!(out, "    if ($scheme = http) {{ return 403; }}").unwrap();
    } else if force_https && bound {
        writeln!(
            out,
            "    if ($armilore_binding_{0} ~ ^https:) {{ return 308 $armilore_binding_{0}; }}",
            site.id
        )
        .unwrap();
    } else if force_https {
        ports.redirect(&mut out, site.id, opts.redirect_map);
    }
    if maintenance {
        opts.maintenance.render(&mut out, hsts.as_deref());
        writeln!(out, "}}").unwrap();
        return Ok(out);
    }
    opts.cors.render_headers(&mut out, site.id, &site_type);
    redirects::render(&mut out, &opts.redirects, &domain, &opts.aliases);
    writeln!(out, "    location ~ /\\.(?!well-known) {{").unwrap();
    writeln!(out, "        deny all;").unwrap();
    writeln!(out, "        return 404;").unwrap();
    writeln!(out, "    }}").unwrap();
    writeln!(out).unwrap();
    presets::render_workbench_directives(
        &mut out,
        site.id,
        &opts.proxy_rules,
        &opts.hotlink,
        &opts.ip_filter,
        &opts.custom_headers,
    );
    if site_type == "proxy" {
        let upstream = normalize_upstream(site.upstream.unwrap_or_default())?;
        writeln!(out, "    location / {{").unwrap();
        writeln!(out, "        proxy_pass {upstream};").unwrap();
        writeln!(out, "        proxy_http_version 1.1;").unwrap();
        writeln!(out, "        proxy_set_header Host $host;").unwrap();
        writeln!(out, "        proxy_set_header Upgrade $http_upgrade;").unwrap();
        writeln!(out, "        proxy_set_header Connection \"upgrade\";").unwrap();
        if upstream.starts_with("https://") {
            writeln!(out, "        proxy_ssl_server_name on;").unwrap();
        }
        writeln!(out, "        proxy_set_header X-Real-IP $remote_addr;").unwrap();
        writeln!(
            out,
            "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;"
        )
        .unwrap();
        writeln!(out, "        proxy_set_header X-Forwarded-Proto $scheme;").unwrap();
        // Inherit all three proxy timeouts from the engine's HTTP configuration.
        writeln!(out, "    }}").unwrap();
    } else {
        writeln!(out, "    root {};", docroot).unwrap();
        writeln!(out, "    index {};", opts.indexes).unwrap();
        if opts.autoindex {
            writeln!(out, "    autoindex on;").unwrap();
        }
        if opts.default_404 {
            writeln!(out, "    error_page 404 =404 @armilore_not_found;").unwrap();
            writeln!(
                out,
                "    location @armilore_not_found {{ try_files /404.html =404; }}"
            )
            .unwrap();
        }
        if opts.rewrite_content.is_empty() {
            out.push_str(presets::rewrite_snippet(&site_type, &opts.rewrite)?);
        } else {
            writeln!(out, "{}", opts.rewrite_content).unwrap();
        }
        if site_type == "php" {
            let socket = socket.ok_or_else(|| anyhow::anyhow!("missing PHP-FPM socket"))?;
            writeln!(out, "    location ~ \\.php(/|$) {{").unwrap();
            writeln!(out, "        fastcgi_split_path_info ^(.+?\\.php)(/.*)$;").unwrap();
            writeln!(out, "        set $armilore_path_info $fastcgi_path_info;").unwrap();
            out.push_str(FPM_STATUS_GUARD);
            writeln!(out, "        try_files $fastcgi_script_name =404;").unwrap();
            writeln!(
                out,
                "        include {};",
                site.paths.fastcgi_params.display()
            )
            .unwrap();
            writeln!(out, "        fastcgi_index index.php;").unwrap();
            writeln!(
                out,
                "        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;"
            )
            .unwrap();
            writeln!(out, "        fastcgi_param PATH_INFO $armilore_path_info;").unwrap();
            writeln!(out, "        fastcgi_param HTTP_PROXY \"\";").unwrap();
            if opts.open_basedir {
                let base = if opts.run_dir.is_empty() {
                    site.docroot
                } else {
                    site.docroot
                        .ancestors()
                        .nth(opts.run_dir.split('/').count())
                        .ok_or_else(|| anyhow::anyhow!("invalid website directory"))?
                };
                ensure!(
                    base.parent().is_some() && !base.to_string_lossy().contains(':'),
                    "invalid open_basedir path"
                );
                writeln!(
                    out,
                    "        fastcgi_param PHP_ADMIN_VALUE \"open_basedir={}/:/tmp/\";",
                    base.display()
                )
                .unwrap();
            }
            if let Some(cache) = page_cache {
                cache.render_fastcgi(&mut out, site.id);
            }
            writeln!(out, "        fastcgi_pass unix:{};", socket.display()).unwrap();
            writeln!(out, "    }}").unwrap();
        }
        writeln!(
            out,
            "    location ~* \\.(php[0-9]*|phtml|phar)(/|$) {{ return 404; }}"
        )
        .unwrap();
    }
    writeln!(out, "}}").unwrap();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> NginxPaths {
        let root = Path::new("/srv/armilore");
        let home = root.join("docker/apps/openresty");
        NginxPaths::under(
            root,
            "openresty",
            "openresty",
            home.join("conf/nginx.conf"),
            home.join("logs"),
        )
    }

    #[test]
    fn website_names_are_normalized_without_relaxing_destination_checks() {
        assert_eq!(
            normalize_site_domain("*.BÜCHER.example.").unwrap(),
            "*.xn--bcher-kva.example"
        );
        assert_eq!(
            normalize_site_domain("2001:0db8::ab").unwrap(),
            "[2001:db8::ab]"
        );
        assert_eq!(normalize_site_domain("[::1]").unwrap(), "[::1]");
        assert_eq!(site_folder("*.example.org"), "_.example.org");
        assert_eq!(normalize_site_domain("foo.*").unwrap(), "foo.*");
        for bad in [
            "[::1]:80",
            "999.1.2.3",
            "*.a.*",
            "test.*.com",
            "*",
            "例.org/path",
            "例.org;",
            "例.org:80",
            "a,b",
            "evil\n.org",
        ] {
            assert!(normalize_site_domain(bad).is_err(), "{bad}");
        }
        assert!(normalize_domain("*.example.org").is_err());
        assert!(normalize_domain("[::1]").is_err());
    }

    #[test]
    fn domain_normalization_and_injection_rejection() {
        assert_eq!(normalize_domain(" Example.COM. ").unwrap(), "example.com");
        assert!(normalize_domain("example.com; include /etc/passwd").is_err());
        assert!(normalize_domain("../etc/passwd").is_err());
        assert!(normalize_domain("bad..example.com").is_err());
        assert!(normalize_domain("example.com:80").is_err());
    }

    #[test]
    fn upstream_validation_rejects_config_injection() {
        assert_eq!(
            normalize_upstream("http://127.0.0.1:3000").unwrap(),
            "http://127.0.0.1:3000"
        );
        assert!(normalize_upstream("http://127.0.0.1:3000; include /etc/passwd").is_err());
        assert!(normalize_upstream("http://127.0.0.1:3000\n}").is_err());
        assert!(normalize_upstream("ftp://127.0.0.1:3000").is_err());
        assert!(normalize_upstream("http:///nohost").is_err());
    }

    #[test]
    fn static_site_renders_managed_nginx_config() {
        let paths = paths();
        let docroot = PathBuf::from("/srv/armilore/sites/example.com");
        let cfg = render_nginx_site(&NginxSiteRender {
            id: 7,
            domain: "example.com",
            site_type: "static",
            docroot: &docroot,
            upstream: None,
            paths: &paths,
        })
        .unwrap();
        assert!(cfg.contains("# Managed by Armilore. site_id=7; domain=example.com"));
        assert!(cfg.contains("server_name example.com;"));
        assert!(cfg.contains(&format!("root {};", docroot.display())));
        assert!(cfg.contains("try_files $uri $uri/ /index.html;"));
        assert!(!cfg.contains("proxy_pass"));
    }

    #[test]
    fn first_publication_uses_the_rendered_index_and_keeps_404_status() {
        let mut spec = serde_json::json!({"default_404":true, "rewrite":"none", "indexes":""});
        let options = SiteOptions::for_save(&mut spec, "example.com", "static").unwrap();
        let expected = "index.html index.htm default.htm default.html";
        assert_eq!(spec["indexes"], expected);
        let cfg = render_site(
            &NginxSiteRender {
                id: 7,
                domain: "example.com",
                site_type: "static",
                docroot: Path::new("/srv/armilore/sites/example.com"),
                upstream: None,
                paths: &paths(),
            },
            &options,
            None,
        )
        .unwrap();
        assert!(cfg.contains(&format!("index {expected};")));
        assert!(cfg.contains("error_page 404 =404 @armilore_not_found;"));
        assert!(cfg.contains("try_files /404.html =404;"));
    }

    #[test]
    fn proxy_site_renders_validated_upstream_and_headers() {
        let paths = paths();
        let cfg = render_nginx_site(&NginxSiteRender {
            id: 8,
            domain: "api.example.com",
            site_type: "proxy",
            docroot: Path::new("/srv/armilore/sites/api.example.com"),
            upstream: Some("http://127.0.0.1:3000"),
            paths: &paths,
        })
        .unwrap();
        assert!(cfg.contains("proxy_pass http://127.0.0.1:3000;"));
        assert!(cfg.contains("proxy_set_header Host $host;"));
        assert!(cfg.contains("proxy_set_header X-Forwarded-Proto $scheme;"));
        assert!(!cfg.contains("proxy_read_timeout"));
        assert!(!cfg.contains("try_files"));
    }

    #[test]
    fn stream_balancer_binds_each_port_and_validates_the_pool() {
        let mut spec = serde_json::json!({
            "stream_ports":[6100,6101], "stream_udp":true, "stream_ipv6":true,
            "stream_algorithm":"least_conn",
            "stream_upstreams":[
                {"server":"127.0.0.1:9000", "strategy":"primary", "weight":2, "max_conns":40},
                {"server":"[::1]:9001", "strategy":"backup"}
            ]
        });
        let options = SiteOptions::for_save(&mut spec, "relay", "stream").unwrap();
        let config = render_site(
            &NginxSiteRender {
                id: 27,
                domain: "relay",
                site_type: "stream",
                docroot: Path::new(""),
                upstream: None,
                paths: &paths(),
            },
            &options,
            None,
        )
        .unwrap();
        assert!(config.contains("least_conn;"));
        assert!(config.contains("max_conns=40;"));
        assert!(config.contains(" backup;"));
        for port in [6100, 6101] {
            assert!(config.contains(&format!("listen {port} udp;")));
            assert!(config.contains(&format!("listen [::]:{port} udp;")));
        }
        spec["stream_algorithm"] = "ip_hash".into();
        assert!(SiteOptions::parse(&spec, "relay", "stream").is_err());
        spec["stream_upstreams"][1]["strategy"] = "primary".into();
        assert!(SiteOptions::parse(&spec, "relay", "stream").is_ok());
        spec["stream_ports"][1] = 6100.into();
        assert!(SiteOptions::parse(&spec, "relay", "stream").is_err());
    }

    #[test]
    fn ipv6_sites_bind_http_and_https_listeners() {
        let paths = paths();
        let cfg = render_site(
            &NginxSiteRender {
                id: 21,
                domain: "example.com",
                site_type: "static",
                docroot: Path::new("/srv/armilore/sites/example.com"),
                upstream: None,
                paths: &paths,
            },
            &SiteOptions {
                ipv6: true,
                certificate_id: Some(3),
                ..Default::default()
            },
            None,
        )
        .unwrap();
        assert!(cfg.contains("listen [::]:80;"));
        assert!(cfg.contains("listen [::]:443 ssl;"));
    }

    #[test]
    fn cors_settings_render_headers_and_preflight() {
        let paths = paths();
        let cfg = render_site(
            &NginxSiteRender {
                id: 22,
                domain: "api.example.com",
                site_type: "proxy",
                docroot: Path::new("/srv/armilore/sites/api.example.com"),
                upstream: Some("http://127.0.0.1:3000"),
                paths: &paths,
            },
            &SiteOptions::parse(&serde_json::json!({"cors":{
                "enabled":true, "allow_origins":"https://App.example.com:443/\nhttps://second.example.com:8443",
                "allow_headers":"Content-Type, Authorization","allow_credentials":true,"preflight":true
            }}), "api.example.com", "proxy").unwrap(),
            None,
        )
        .unwrap();
        assert!(cfg.contains("Access-Control-Allow-Origin"));
        assert!(cfg.contains("GET,POST,OPTIONS,PUT,DELETE"));
        assert!(cfg.contains("Access-Control-Allow-Credentials"));
        assert!(cfg.contains("if ($armilore_preflight_s22) { return 204; }"));
        assert!(cfg.contains("\"https://app.example.com\" $http_origin;"));
        assert!(cfg.contains("\"https://second.example.com:8443\" $http_origin;"));
        assert!(cfg.contains("add_header Vary Origin always;"));
        assert!(cfg.contains("proxy_hide_header Access-Control-Allow-Origin;"));
        assert!(cfg.find("map $http_origin").unwrap() < cfg.find("server {").unwrap());
    }

    #[test]
    fn cors_rejects_wildcard_credentials_and_nginx_meta() {
        let wildcard = CorsConfig {
            enabled: true,
            allow_origins: "*".into(),
            allow_credentials: true,
            ..Default::default()
        };
        assert!(wildcard.validate().is_err());
        let injected = CorsConfig {
            enabled: true,
            allow_origins: "https://example.com; return 200".into(),
            ..Default::default()
        };
        assert!(injected.validate().is_err());
    }

    #[test]
    fn real_ip_settings_normalize_and_render_trusted_proxy_chain() {
        let config = RealIpConfig {
            enabled: true,
            trusted: vec![" 10.0.0.7/8 ".into(), "192.168.1.8".into()],
            header: "X-Forwarded-For".into(),
            recursive: true,
            ..Default::default()
        }
        .validate()
        .unwrap();
        assert_eq!(config.trusted, ["10.0.0.0/8", "192.168.1.8"]);
        let mut rendered = String::new();
        config.render(&mut rendered);
        assert!(rendered.contains("set_real_ip_from 10.0.0.0/8;"));
        assert!(rendered.contains("real_ip_header X-Forwarded-For;"));
        assert!(rendered.contains("real_ip_recursive on;"));
    }

    #[test]
    fn real_ip_settings_reject_invalid_header_and_empty_trust() {
        assert!(
            RealIpConfig {
                enabled: true,
                header: "X-Real-IP".into(),
                ..Default::default()
            }
            .validate()
            .is_err()
        );
        assert!(
            RealIpConfig {
                enabled: true,
                trusted: vec!["127.0.0.1".into()],
                header: "custom".into(),
                custom_header: "X-Client-IP; return 200".into(),
                ..Default::default()
            }
            .validate()
            .is_err()
        );
    }

    #[test]
    fn docroot_validation_requires_absolute_safe_path() {
        let base = std::env::temp_dir();
        let default = base.join("armilore-test-site");
        assert_eq!(resolve_docroot(None, &default).unwrap(), default.clone());
        assert!(resolve_docroot(Some("relative/path"), &default).is_err());
        let injected = format!("{}; include /etc/passwd", base.display());
        assert!(resolve_docroot(Some(&injected), &default).is_err());
        let traversal = base.join("..").join("etc");
        assert!(resolve_docroot(Some(&traversal.to_string_lossy()), &default).is_err());
        let custom = base.join("armilore-custom-site");
        assert_eq!(
            resolve_docroot(Some(&custom.to_string_lossy()), &default).unwrap(),
            custom
        );
    }

    #[test]
    fn php_site_supports_path_info_and_subpath_basic_auth_cannot_be_bypassed() {
        let paths = paths();
        let socket = PathBuf::from("/srv/armilore/docker/run/php/php84/php-fpm.sock");
        let auth = presets::validate_basic_auth(&presets::BasicAuthConfig {
            enabled: true,
            realm: "Admin".into(),
            path: "/admin".into(),
            username: "ops".into(),
            password: "StrongPassword123".into(),
            htpasswd_entry: String::new(),
        })
        .unwrap();
        let cfg = render_site(
            &NginxSiteRender {
                id: 19,
                domain: "blog.example.com",
                site_type: "php",
                docroot: Path::new("/srv/armilore/sites/blog.example.com"),
                upstream: None,
                paths: &paths,
            },
            &SiteOptions {
                rewrite: "typecho".into(),
                basic_auth: auth,
                ..Default::default()
            },
            Some(&socket),
        )
        .unwrap();

        assert!(cfg.contains("fastcgi_pass unix:/srv/armilore/docker/run/php/php84/php-fpm.sock;"));
        assert!(cfg.contains("/srv/armilore/docker/apps/openresty/conf/fastcgi_params"));
        // PATH_INFO support for Typecho / ThinkPHP / PHP routing
        assert!(cfg.contains("location ~ \\.php(/|$) {"));
        assert!(cfg.contains("fastcgi_split_path_info ^(.+?\\.php)(/.*)$;"));
        assert!(cfg.contains("set $armilore_path_info $fastcgi_path_info;"));
        assert!(cfg.contains(FPM_STATUS_GUARD));
        assert!(cfg.contains("try_files $fastcgi_script_name =404;"));
        assert!(cfg.contains("fastcgi_param PATH_INFO $armilore_path_info;"));

        // Subpath Basic Auth uses http-scope maps evaluated before rewrites (no `location ^~ /admin` hijack)
        let map_pos = cfg.find("map $uri $armilore_auth_orig_s19 {").unwrap();
        let server_pos = cfg.find("server {").unwrap();
        let init_pos = cfg
            .find("set $armilore_auth_init_s19 $armilore_auth_orig_s19;")
            .unwrap();
        let rewrite_pos = cfg.find("rewrite ^(.*)$ /index.php$1 last;").unwrap();
        assert!(map_pos < server_pos);
        assert!(init_pos > server_pos && init_pos < rewrite_pos);
        assert!(cfg.contains("auth_basic $armilore_auth_realm_s19;"));
        assert!(cfg.contains("auth_basic_user_file $armilore_auth_file_s19;"));
        assert!(cfg.contains("auth_basic off;"));
        assert!(!cfg.contains("location ^~ /admin"));
    }
}
