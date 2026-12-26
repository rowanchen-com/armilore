//! Nginx site configs: validation of every value that is rendered into a config (domain,
//! site type, upstream, document root) and rendering of the managed `server` block.

use crate::sites::presets::{
    self, BasicAuthConfig, CustomHeader, HotlinkConfig, IpFilterConfig, ProxyRule, RateLimitConfig,
    SslPolicy,
};
use anyhow::{Result, bail, ensure};
use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};

/// A saved site always keeps its original deployment. Never infer a new target
/// just because another binary becomes available on the same machine.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Deployment {
    #[default]
    Standalone,
    System,
}
impl Deployment {
    pub fn from_spec(spec: &serde_json::Value) -> Result<Self> {
        match spec.get("deployment") {
            None => Ok(Self::Standalone),
            Some(value) => Ok(serde_json::from_value(value.clone())?),
        }
    }
    pub fn paths(self, state: &crate::state::AppState) -> Result<NginxPaths> {
        match self {
            Self::Standalone => Ok(NginxPaths::from_root(&state.layout.root)),
            Self::System => {
                ensure!(
                    state.full_host_access,
                    "system Nginx requires a Linux production host"
                );
                Ok(NginxPaths::system(&state.layout.root))
            }
        }
    }
}

/// Fixed locations for the supported Nginx deployments.
#[derive(Debug, Clone)]
pub struct NginxPaths {
    pub home: PathBuf,
    pub certificates: PathBuf,
    pub acme_webroot: PathBuf,
    pub auth_dir: PathBuf,
    pub fastcgi_params: PathBuf,
    pub available: PathBuf,
    pub enabled: PathBuf,
    pub logs: PathBuf,
    pub bin: PathBuf,
    pub conf: PathBuf,
}

impl NginxPaths {
    pub fn from_root(root: &Path) -> Self {
        let home = root.join("server").join("nginx");
        let conf_root = home.join("conf");
        Self {
            certificates: root.join("panel/cert/sites"),
            acme_webroot: root.join("panel/cert/acme-webroot"),
            auth_dir: root.join("panel/conf/site-auth"),
            fastcgi_params: conf_root.join("fastcgi_params"),
            available: conf_root.join("sites-available"),
            enabled: conf_root.join("sites-enabled"),
            logs: home.join("logs"),
            bin: home.join("sbin").join("nginx"),
            conf: conf_root.join("nginx.conf"),
            home,
        }
    }

    pub fn system(root: &Path) -> Self {
        let deb_avail = Path::new("/etc/nginx/sites-available");
        let deb_enabled = Path::new("/etc/nginx/sites-enabled");
        let (available, enabled) = if deb_avail.is_dir() && deb_enabled.is_dir() {
            (deb_avail.to_path_buf(), deb_enabled.to_path_buf())
        } else {
            // OpenCloudOS 9 / Alibaba Cloud Linux 3 / Rocky / Alma / openEuler / Anolis
            // load `/etc/nginx/conf.d/*.conf` by default without `sites-enabled`.
            (
                PathBuf::from("/etc/nginx/armilore-sites-available"),
                PathBuf::from("/etc/nginx/conf.d"),
            )
        };
        Self {
            home: PathBuf::new(),
            conf: "/etc/nginx/nginx.conf".into(),
            bin: "/usr/sbin/nginx".into(),
            available,
            enabled,
            logs: "/var/log/nginx".into(),
            fastcgi_params: "/etc/nginx/fastcgi_params".into(),
            certificates: root.join("panel/cert/sites"),
            acme_webroot: root.join("panel/cert/acme-webroot"),
            auth_dir: root.join("panel/conf/site-auth"),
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
    pub rewrite: String,
    pub certificate_id: Option<i64>,
    pub force_https: bool,
    pub default_server: bool,
    pub client_max_body_size: String,
    pub proxy_rules: Vec<ProxyRule>,
    pub hotlink: HotlinkConfig,
    pub basic_auth: BasicAuthConfig,
    pub rate_limit: RateLimitConfig,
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

pub fn php_socket(root: &Path, id: &str) -> Result<PathBuf> {
    let (source, version) = id.split_once(':').unwrap_or(("", ""));
    let parts: Vec<_> = version.split('.').collect();
    ensure!(
        matches!(parts.len(), 2 | 3)
            && parts
                .iter()
                .all(|s| (1..=3).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())),
        "select a PHP-FPM version"
    );
    match source {
        "managed" => Ok(root
            .join("server/php")
            .join(version)
            .join("run/php-fpm.sock")),
        "system" => {
            let deb = PathBuf::from(format!("/run/php/php{version}-fpm.sock"));
            if socket_exists(&deb) || Path::new(&format!("/usr/sbin/php-fpm{version}")).is_file() {
                Ok(deb)
            } else {
                let rhel = PathBuf::from("/run/php-fpm/www.sock");
                if socket_exists(&rhel) || Path::new("/usr/sbin/php-fpm").is_file() {
                    Ok(rhel)
                } else {
                    Ok(deb)
                }
            }
        }
        _ => bail!("unknown PHP provider"),
    }
}

pub fn socket_exists(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        path.metadata().is_ok_and(|m| m.file_type().is_socket())
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        false
    }
}

pub fn php_runtimes(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    for (source, dir) in [
        ("managed", root.join("server/php")),
        ("system", PathBuf::from("/run/php")),
    ] {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let version = if source == "system" {
                let Some(v) = name
                    .strip_prefix("php")
                    .and_then(|n| n.strip_suffix("-fpm.sock"))
                else {
                    continue;
                };
                v
            } else {
                &name
            };
            let id = format!("{source}:{version}");
            if php_socket(root, &id).is_ok_and(|p| socket_exists(&p)) {
                found.push(id);
            }
        }
    }
    // Also detect single-version system PHP-FPM on dnf distros (OpenCloudOS / Alibaba Cloud Linux / Rocky / Alma).
    let rhel_sock = Path::new("/run/php-fpm/www.sock");
    if socket_exists(rhel_sock)
        && Path::new("/usr/sbin/php-fpm").is_file()
        && let Ok(out) = std::process::Command::new("/usr/sbin/php-fpm")
            .arg("-v")
            .output()
        && out.status.success()
    {
        let stdout = String::from_utf8_lossy(&out.stdout);
        if let Some(ver) = stdout
            .split_whitespace()
            .find(|tok| tok.chars().next().is_some_and(|c| c.is_ascii_digit()))
            .map(|tok| tok.split('.').take(2).collect::<Vec<_>>().join("."))
            && !ver.is_empty()
        {
            let id = format!("system:{ver}");
            if !found.contains(&id) {
                found.push(id);
            }
        }
    }
    found.sort();
    found
}

impl SiteOptions {
    pub fn parse(spec: &serde_json::Value, domain: &str, kind: &str) -> Result<Self> {
        let mut opts: Self = serde_json::from_value(spec.clone())?;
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
        opts.custom_headers = presets::validate_custom_headers(&opts.custom_headers)?;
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
    presets::render_basic_auth_maps(&mut out, site.id, &htpasswd_path, &opts.basic_auth);
    writeln!(out, "server {{").unwrap();
    writeln!(out, "    listen 80{default_flag};").unwrap();
    let names = std::iter::once(domain.as_str())
        .chain(opts.aliases.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ");
    writeln!(out, "    server_name {names};").unwrap();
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
            writeln!(
                out,
                "    add_header Strict-Transport-Security \"max-age=31536000; includeSubDomains\" always;"
            )
            .unwrap();
        }
    }
    writeln!(out, "    server_tokens off;").unwrap();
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
    presets::render_server_basic_auth(&mut out, site.id, &htpasswd_path, &opts.basic_auth);
    writeln!(out, "    location ^~ /.well-known/acme-challenge/ {{").unwrap();
    writeln!(out, "        root {};", site.paths.acme_webroot.display()).unwrap();
    writeln!(out, "        default_type \"text/plain\";").unwrap();
    writeln!(out, "        auth_basic off;").unwrap();
    writeln!(out, "        allow all;").unwrap();
    writeln!(out, "    }}").unwrap();
    if opts.certificate_id.is_some() && opts.force_https {
        writeln!(
            out,
            "    if ($scheme = http) {{ return 308 https://$host$request_uri; }}"
        )
        .unwrap();
    }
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
        let upstream = normalize_upstream(site.upstream.unwrap_or("http://127.0.0.1:3000"))?;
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
        NginxPaths::from_root(Path::new("/srv/armilore"))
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
