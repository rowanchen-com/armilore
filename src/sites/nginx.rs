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

/// Every operation on a website uses one set of paths from the same deployment.
#[derive(Debug, Clone)]
pub struct NginxPaths {
    pub home: PathBuf,
    pub certificates: PathBuf,
    pub acme_webroot: PathBuf,
    pub auth_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub fastcgi_params: PathBuf,
    pub available: PathBuf,
    pub enabled: PathBuf,
    pub logs: PathBuf,
    pub bin: PathBuf,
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
            home.starts_with(root.join("server").join(&provider.package)),
            "invalid web server prefix"
        );
        Ok(Self::under(
            root,
            home,
            provider.config.clone(),
            provider.logs.clone(),
        ))
    }

    fn under(root: &Path, home: &Path, conf: PathBuf, logs: PathBuf) -> Self {
        let conf_root = conf.parent().expect("configuration file has a parent");
        Self {
            certificates: root.join("panel/cert/sites"),
            acme_webroot: crate::config::acme_webroot(root),
            auth_dir: root.join("server/site-auth"),
            cache_dir: root.join("server/site-cache"),
            fastcgi_params: conf_root.join("fastcgi_params"),
            available: conf_root.join("sites-available"),
            enabled: conf_root.join("sites-enabled"),
            logs,
            bin: home.join("sbin").join("nginx"),
            conf,
            home: home.to_path_buf(),
        }
    }

    pub fn present(&self) -> bool {
        self.bin.is_file() && self.conf.is_file()
    }
}

pub fn config_file_name(id: i64) -> String {
    format!("armilore-{id}.conf")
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

pub fn normalize_site_type(raw: &str) -> Result<String> {
    let value = raw.trim().to_ascii_lowercase();
    match value.as_str() {
        "static" | "proxy" | "php" => Ok(value),
        _ => bail!("unsupported site type: {}", raw.trim()),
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

pub fn resolve_docroot(spec_root: Option<&str>, default: &Path) -> Result<PathBuf> {
    let Some(raw) = spec_root else {
        return Ok(default.to_path_buf());
    };
    let raw = raw.trim();
    ensure!(!raw.is_empty(), "site root cannot be empty");
    ensure!(
        !raw.chars().any(|c| c.is_control()
            || c.is_whitespace()
            || matches!(c, ';' | '{' | '}' | '"' | '\'' | '$' | '`')),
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

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub struct SiteOptions {
    pub aliases: Vec<String>,
    pub run_dir: String,
    pub indexes: String,
    pub php: String,
    /// Optional dedicated PHP-FPM pool created by the runtime package.
    #[serde(default)]
    pub fastcgi_pool: String,
    pub rewrite: String,
    pub certificate_id: Option<i64>,
    pub force_https: bool,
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
    pub ssl_policy: SslPolicy,
}

fn valid_part(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.starts_with('.')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl SiteOptions {
    /// New sites, edits and clones persist the same normalized rules.
    pub fn for_save(spec: &mut serde_json::Value, domain: &str, kind: &str) -> Result<Self> {
        use serde_json::json;
        if kind != "php"
            && let Some(object) = spec.as_object_mut()
        {
            object.remove("page_cache");
            object.insert(
                "fastcgi_pool".into(),
                serde_json::Value::String(String::new()),
            );
        }
        let options = Self::parse(spec, domain, kind)?;
        ensure!(
            options.ip_filter.mode == "none" || !options.ip_filter.entries.is_empty(),
            "an enabled IP filter requires at least one address"
        );
        spec["aliases"] = json!(options.aliases);
        spec["proxy_rules"] = json!(options.proxy_rules);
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
        spec["ssl_policy"] = json!(options.ssl_policy);
        spec["client_max_body_size"] = json!(options.client_max_body_size);
        spec["default_server"] = json!(options.default_server);
        Ok(options)
    }

    pub fn parse(spec: &serde_json::Value, domain: &str, kind: &str) -> Result<Self> {
        let mut opts: Self = serde_json::from_value(spec.clone())?;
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
            *alias = normalize_domain(alias)?;
            ensure!(names.insert(alias.clone()), "duplicate domain: {alias}");
        }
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
                    "index.php index.html"
                } else {
                    "index.html index.htm"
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
        }
        opts.client_max_body_size =
            presets::validate_client_max_body_size(&opts.client_max_body_size)?;
        ensure!(opts.proxy_rules.len() <= 32, "too many proxy rules");
        let mut validated_rules = Vec::with_capacity(opts.proxy_rules.len());
        let mut seen_paths = std::collections::HashSet::new();
        for rule in &opts.proxy_rules {
            let v = presets::validate_proxy_rule(rule, normalize_upstream)?;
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
        if !matches!(
            opts.ssl_policy.tls_profile.as_str(),
            "modern" | "intermediate"
        ) {
            opts.ssl_policy.tls_profile = "intermediate".into();
        }
        Ok(opts)
    }
}

#[cfg(test)]
fn render_nginx_site(site: &NginxSiteRender<'_>) -> Result<String> {
    let opts = SiteOptions::parse(&serde_json::json!({}), site.domain, site.site_type)?;
    render_site(site, &opts, None)
}

const CHALLENGE_EXCEPTION: &str =
    r"    if ($uri ~ ^/\.well-known/acme-challenge/[a-zA-Z0-9_-]+$) { break; }";

pub fn render_site(
    site: &NginxSiteRender<'_>,
    opts: &SiteOptions,
    socket: Option<&Path>,
) -> Result<String> {
    let domain = normalize_domain(site.domain)?;
    let site_type = normalize_site_type(site.site_type)?;
    let docroot = site.docroot.to_string_lossy();
    ensure!(
        !docroot.chars().any(|c| c.is_control()
            || c.is_whitespace()
            || matches!(c, ';' | '{' | '}' | '"' | '\'' | '$' | '`')),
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
    let default_flag = if opts.default_server {
        " default_server"
    } else {
        ""
    };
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
        opts.rate_limit.render_zones(&mut out, site.id);
        presets::render_hotlink_map(&mut out, site.id, &opts.hotlink);
        presets::render_basic_auth_maps(&mut out, site.id, &htpasswd_path, &opts.basic_auth);
    }
    writeln!(out, "server {{").unwrap();
    writeln!(out, "    listen 80{default_flag};").unwrap();
    let names = std::iter::once(domain.as_str())
        .chain(opts.aliases.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    writeln!(out, "    server_name {names};").unwrap();
    let mut hsts = None;
    if let Some(id) = opts.certificate_id {
        let cert = site.paths.certificates.join(format!("site-{id}"));
        writeln!(out, "    listen 443 ssl{default_flag};").unwrap();
        if opts.ssl_policy.http2 {
            writeln!(out, "    http2 on;").unwrap();
        }
        writeln!(out, "    ssl_certificate {}.pem;", cert.display()).unwrap();
        writeln!(out, "    ssl_certificate_key {}.key;", cert.display()).unwrap();
        let protocols = if opts.ssl_policy.tls_profile == "modern" {
            "TLSv1.3"
        } else {
            "TLSv1.2 TLSv1.3"
        };
        writeln!(out, "    ssl_protocols {protocols};").unwrap();
        writeln!(out, "    ssl_prefer_server_ciphers off;").unwrap();
        if opts.ssl_policy.hsts {
            let scope = if opts.ssl_policy.hsts_subdomains {
                "; includeSubDomains"
            } else {
                ""
            };
            let value = format!("max-age=31536000{scope}");
            writeln!(
                out,
                "    add_header Strict-Transport-Security \"{value}\" always;"
            )
            .unwrap();
            hsts = Some(value);
        }
    }
    writeln!(out, "    server_tokens off;").unwrap();
    if page_cache.is_some() {
        // A location-level add_header would override inherited HSTS and security headers.
        writeln!(
            out,
            "    add_header X-Armilore-Cache $upstream_cache_status always;"
        )
        .unwrap();
    }
    writeln!(out, "    access_log {};", access_log.display()).unwrap();
    writeln!(out, "    error_log {} warn;", error_log.display()).unwrap();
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
    if force_https || (!maintenance && opts.redirects.iter().any(|rule| rule.enabled)) {
        // Server rewrites run before location selection, including the ACME location.
        writeln!(out, "{CHALLENGE_EXCEPTION}").unwrap();
    }
    if force_https {
        writeln!(
            out,
            "    if ($scheme = http) {{ return 308 https://$host$request_uri; }}"
        )
        .unwrap();
    }
    if maintenance {
        opts.maintenance.render(&mut out, hsts.as_deref());
        writeln!(out, "}}").unwrap();
        return Ok(out);
    }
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
        writeln!(out, "        proxy_read_timeout 60s;").unwrap();
        writeln!(out, "    }}").unwrap();
    } else {
        writeln!(out, "    root {};", docroot).unwrap();
        writeln!(out, "    index {};", opts.indexes).unwrap();
        out.push_str(presets::rewrite_snippet(&site_type, &opts.rewrite)?);
        if site_type == "php" {
            let socket = socket.ok_or_else(|| anyhow::anyhow!("missing PHP-FPM socket"))?;
            writeln!(out, "    location ~ \\.php(/|$) {{").unwrap();
            writeln!(out, "        fastcgi_split_path_info ^(.+?\\.php)(/.*)$;").unwrap();
            writeln!(out, "        set $armilore_path_info $fastcgi_path_info;").unwrap();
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
        let home = root.join("server/nginx");
        NginxPaths::under(root, &home, home.join("conf/nginx.conf"), home.join("logs"))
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
        assert!(!cfg.contains("try_files"));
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
        let socket = PathBuf::from("/run/php/php8.4-fpm.sock");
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

        // PATH_INFO support for Typecho / ThinkPHP / PHP routing
        assert!(cfg.contains("location ~ \\.php(/|$) {"));
        assert!(cfg.contains("fastcgi_split_path_info ^(.+?\\.php)(/.*)$;"));
        assert!(cfg.contains("set $armilore_path_info $fastcgi_path_info;"));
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
