//! Validated Nginx website workbench presets and security/proxy/rewrite renderers.
//! Every user-supplied value is strictly checked before being rendered into Nginx syntax.

use crate::ops::ip::IpRange;
use anyhow::{Result, ensure};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct ProxyRule {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub group: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sni: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub response_headers: Vec<CustomHeader>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub substitutions: Vec<Replacement>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub cache_key: String,
    #[serde(skip_serializing_if = "zero_epoch")]
    pub cache_epoch: u64,
    pub path: String,
    pub upstream: String,
    pub host_header: String,
    pub websocket: bool,
    pub cache_seconds: u32,
    pub proxy_cache_seconds: u32,
    pub request_headers: Vec<CustomHeader>,
}

fn zero_epoch(value: &u64) -> bool {
    *value == 0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Replacement {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct HotlinkConfig {
    pub reject_code: u16,
    pub skip_log: bool,
    pub enabled: bool,
    pub allow_empty_referer: bool,
    pub domains: Vec<String>,
    pub extensions: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct BasicAuthConfig {
    pub enabled: bool,
    pub realm: String,
    pub path: String,
    pub username: String,
    /// Cleartext password sent on update (never returned to UI); cleared after hashing.
    #[serde(default)]
    pub password: String,
    /// Stored htpasswd line (`user:$apr1$...` or `user:{SHA}...` or `user:{PLAIN}...`).
    #[serde(default)]
    pub htpasswd_entry: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct IpFilterConfig {
    /// `none`, `allow` (whitelist), or `deny` (blacklist).
    pub mode: String,
    pub entries: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct CustomHeader {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SslPolicy {
    pub preload: bool,
    pub ocsp: bool,
    pub disable_http: bool,
    pub ciphers: String,
    pub http2: bool,
    pub http3: bool,
    pub hsts: bool,
    pub hsts_subdomains: bool,
    /// `modern` (TLSv1.3 only) or `intermediate` (TLSv1.2 + TLSv1.3).
    pub tls_profile: String,
}

impl Default for SslPolicy {
    fn default() -> Self {
        Self {
            http2: true,
            http3: false,
            hsts: false,
            hsts_subdomains: false,
            preload: false,
            ocsp: false,
            disable_http: false,
            ciphers: String::new(),
            tls_profile: "intermediate".into(),
        }
    }
}

pub struct RewritePreset {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    pub description: &'static str,
    pub snippet: &'static str,
}

pub const REWRITE_PRESETS: &[RewritePreset] = &[
    RewritePreset {
        id: "none",
        name: "Default (=404)",
        kind: "all",
        description: "Serve static files directly and return 404 when missing.",
        snippet: "    location / {\n        try_files $uri $uri/ =404;\n    }\n",
    },
    RewritePreset {
        id: "spa",
        name: "SPA (React / Vue / Nuxt / Vite)",
        kind: "static",
        description: "Fallback unknown routes to /index.html for History API apps.",
        snippet: "    location / {\n        try_files $uri $uri/ /index.html;\n    }\n",
    },
    RewritePreset {
        id: "front",
        name: "PHP Front Controller",
        kind: "php",
        description: "Route non-file requests to /index.php?$query_string.",
        snippet: "    location / {\n        try_files $uri $uri/ /index.php?$query_string;\n    }\n",
    },
    RewritePreset {
        id: "wordpress",
        name: "WordPress",
        kind: "php",
        description: "Permalinks rewrite + block direct xmlrpc.php abuse.",
        snippet: "    location / {\n        try_files $uri $uri/ /index.php?$args;\n    }\n    location = /xmlrpc.php {\n        deny all;\n        return 403;\n    }\n",
    },
    RewritePreset {
        id: "laravel",
        name: "Laravel",
        kind: "php",
        description: "Front controller rewrite with clean query forwarding.",
        snippet: "    location / {\n        try_files $uri $uri/ /index.php?$query_string;\n    }\n    location = /favicon.ico { access_log off; log_not_found off; }\n    location = /robots.txt  { access_log off; log_not_found off; }\n",
    },
    RewritePreset {
        id: "thinkphp",
        name: "ThinkPHP 6 / 8",
        kind: "php",
        description: "PATH_INFO rewrite compatible with ThinkPHP routing.",
        snippet: "    location / {\n        if (!-e $request_filename) {\n            rewrite ^(.*)$ /index.php?s=/$1 last;\n        }\n    }\n",
    },
    RewritePreset {
        id: "typecho",
        name: "Typecho",
        kind: "php",
        description: "Typecho clean permalink rewrite rule.",
        snippet: "    location / {\n        if (!-e $request_filename) {\n            rewrite ^(.*)$ /index.php$1 last;\n        }\n    }\n",
    },
    RewritePreset {
        id: "drupal",
        name: "Drupal",
        kind: "php",
        description: "Drupal clean URLs and private file protection.",
        snippet: "    location / {\n        try_files $uri /index.php?$query_string;\n    }\n    location ~ ^/sites/.*/private/ {\n        return 403;\n    }\n",
    },
    RewritePreset {
        id: "discuz",
        name: "Discuz",
        kind: "php",
        description: "Forum and thread links.",
        snippet: "    location / {\n        rewrite ^/forum-([0-9]+)-([0-9]+)\\.html$ /forumdisplay.php?fid=$1&page=$2 last;\n        rewrite ^/thread-([0-9]+)-([0-9]+)-[0-9]+\\.html$ /viewthread.php?tid=$1&page=$2 last;\n        try_files $uri $uri/ =404;\n    }\n",
    },
    RewritePreset {
        id: "discuzx",
        name: "Discuz X",
        kind: "php",
        description: "Forum, thread and portal links.",
        snippet: "    location / {\n        rewrite ^/forum-([0-9]+)-([0-9]+)\\.html$ /forum.php?mod=forumdisplay&fid=$1&page=$2 last;\n        rewrite ^/thread-([0-9]+)-([0-9]+)-[0-9]+\\.html$ /forum.php?mod=viewthread&tid=$1&page=$2 last;\n        rewrite ^/article-([0-9]+)-([0-9]+)\\.html$ /portal.php?mod=view&aid=$1&page=$2 last;\n        try_files $uri $uri/ =404;\n    }\n",
    },
    RewritePreset {
        id: "flarum",
        name: "Flarum",
        kind: "php",
        description: "Use the public directory.",
        snippet: "    location / { try_files $uri $uri/ /index.php?$args; }\n    location = /config.php { return 404; }\n",
    },
    RewritePreset {
        id: "joomla",
        name: "Joomla",
        kind: "php",
        description: "Site and API routes.",
        snippet: "    location / { try_files $uri $uri/ /index.php?$args; }\n    location /api/ { try_files $uri /api/index.php?$args; }\n",
    },
    RewritePreset {
        id: "symfony",
        name: "Symfony",
        kind: "php",
        description: "Use the public directory.",
        snippet: "    location / { try_files $uri /index.php$is_args$args; }\n",
    },
    RewritePreset {
        id: "codeigniter",
        name: "CodeIgniter",
        kind: "php",
        description: "Pass routes as PATH_INFO.",
        snippet: "    location / { try_files $uri $uri/ /index.php$uri$is_args$args; }\n",
    },
    RewritePreset {
        id: "yii2",
        name: "Yii 2",
        kind: "php",
        description: "Use the web directory.",
        snippet: "    location / { try_files $uri $uri/ /index.php?$args; }\n",
    },
    RewritePreset {
        id: "zblog",
        name: "Z-BlogPHP",
        kind: "php",
        description: "Use the blog router.",
        snippet: "    location / { try_files $uri $uri/ /index.php?$query_string; }\n    location /zb_users/data/ { return 404; }\n",
    },
    RewritePreset {
        id: "halo",
        name: "Halo (static export)",
        kind: "static",
        description: "Serve exported HTML routes.",
        snippet: "    location / { try_files $uri $uri/ $uri.html =404; }\n",
    },
];

pub fn list_rewrite_presets() -> Vec<Value> {
    REWRITE_PRESETS
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "kind": p.kind,
                "description": p.description,
                "snippet": p.snippet
            })
        })
        .collect()
}

pub fn rewrite_snippet(site_type: &str, preset_id: &str) -> Result<&'static str> {
    let key = if preset_id.is_empty() {
        if site_type == "static" { "spa" } else { "none" }
    } else {
        preset_id
    };
    let found = REWRITE_PRESETS
        .iter()
        .find(|p| p.id == key)
        .ok_or_else(|| anyhow::anyhow!("unknown rewrite preset: {key}"))?;
    ensure!(
        found.kind == "all" || found.kind == site_type,
        "rewrite preset '{key}' is not valid for site type '{site_type}'"
    );
    Ok(found.snippet)
}

/// The structured editor is limited to routing. Other Nginx directives belong
/// in the full configuration editor with its separate ownership checks.
pub(crate) fn validate_rewrite(text: &str) -> Result<()> {
    ensure!(text.len() <= 32 * 1024, "rewrite rules are too large");
    let mut depth = 0_u8;
    let mut has_route = false;
    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or_default().trim();
        if line.is_empty() {
            continue;
        }
        ensure!(
            !line.ends_with('\\') && !line.contains(['"', '\'', '\0']),
            "unsupported rewrite syntax"
        );
        for statement in line.split_inclusive([';', '{', '}']) {
            let statement = statement.trim();
            if statement.is_empty() {
                continue;
            }
            let command = statement
                .split_ascii_whitespace()
                .next()
                .unwrap_or_default();
            if statement == "}" && depth > 0 {
                depth -= 1;
            } else if statement.ends_with('{')
                && ((command == "location" && depth == 0) || (command == "if" && depth < 2))
            {
                depth += 1;
            } else if statement.ends_with(';')
                && matches!(
                    command,
                    "rewrite"
                        | "try_files"
                        | "return"
                        | "break"
                        | "deny"
                        | "allow"
                        | "log_not_found"
                )
            {
                has_route = true;
            } else {
                ensure!(
                    statement == "access_log off;",
                    "unsupported rewrite directive: {command}"
                );
            }
        }
    }
    ensure!(depth == 0 && has_route, "incomplete rewrite rules");
    Ok(())
}

fn no_nginx_meta(s: &str) -> bool {
    !s.chars()
        .any(|c| c.is_control() || matches!(c, ';' | '{' | '}' | '"' | '\'' | '\\' | '#' | '`'))
}

pub fn validate_location_path(raw: &str) -> Result<String> {
    let p = raw.trim();
    ensure!(
        p.starts_with('/')
            && p.len() <= 256
            && !p.contains("..")
            && !p.chars().any(char::is_whitespace)
            && no_nginx_meta(p),
        "invalid location path: {p}"
    );
    Ok(p.to_string())
}

pub fn validate_proxy_rule(
    rule: &ProxyRule,
    normalize_upstream: fn(&str) -> Result<String>,
) -> Result<ProxyRule> {
    let path = validate_location_path(&rule.path)?;
    ensure!(
        path != "/" && !path.starts_with("/.well-known/acme-challenge/"),
        "proxy path conflicts with the site root or certificate challenge"
    );
    let upstream = normalize_upstream(&rule.upstream)?;
    let host_header = rule.host_header.trim().to_string();
    if !host_header.is_empty() {
        ensure!(
            host_header.len() <= 253
                && host_header
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric()
                        || matches!(b, b'.' | b'-' | b':' | b'$' | b'_')),
            "invalid proxy Host header"
        );
    }
    ensure!(rule.cache_seconds <= 86400 * 30, "cache_seconds too large");
    ensure!(
        rule.proxy_cache_seconds <= 86400 * 30,
        "proxy cache TTL too large"
    );
    let response_headers = validate_custom_headers(&rule.response_headers)?;
    for header in &response_headers {
        let name = header.name.to_ascii_lowercase();
        ensure!(
            !name.starts_with("access-control-")
                && !matches!(
                    name.as_str(),
                    "connection"
                        | "transfer-encoding"
                        | "content-length"
                        | "upgrade"
                        | "set-cookie"
                        | "strict-transport-security"
                        | "alt-svc"
                ),
            "managed response header: {}",
            header.name
        );
    }
    ensure!(rule.substitutions.len() <= 16, "too many substitutions");
    for item in &rule.substitutions {
        ensure!(
            !item.from.is_empty()
                && [&item.from, &item.to]
                    .iter()
                    .all(|s| s.len() <= 512 && no_nginx_meta(s) && !s.contains('$')),
            "invalid replacement"
        );
    }
    let sni = if rule.sni.is_empty() {
        String::new()
    } else {
        ensure!(upstream.starts_with("https://"), "SNI requires HTTPS");
        super::nginx::normalize_domain(&rule.sni)?
    };
    ensure!(
        matches!(rule.cache_key.as_str(), "" | "uri" | "language" | "device"),
        "invalid proxy cache key"
    );
    let request_headers = validate_custom_headers(&rule.request_headers)?;
    let mut seen = std::collections::BTreeSet::new();
    for header in &request_headers {
        let name = header.name.to_ascii_lowercase();
        ensure!(
            !matches!(
                name.as_str(),
                "host"
                    | "connection"
                    | "upgrade"
                    | "content-length"
                    | "transfer-encoding"
                    | "x-real-ip"
                    | "x-forwarded-for"
                    | "x-forwarded-proto"
            ) && (rule.substitutions.is_empty() || name != "accept-encoding")
                && seen.insert(name),
            "duplicate or managed request header: {}",
            header.name
        );
    }
    ensure!(
        rule.proxy_cache_seconds == 0
            || (!seen.contains("authorization") && !seen.contains("cookie")),
        "turn off proxy caching for authenticated upstreams"
    );
    Ok(ProxyRule {
        response_headers,
        sni,
        group: rule.group.clone(),
        substitutions: rule.substitutions.clone(),
        cache_key: rule.cache_key.clone(),
        cache_epoch: rule.cache_epoch,
        path,
        upstream,
        host_header,
        websocket: rule.websocket,
        cache_seconds: rule.cache_seconds,
        proxy_cache_seconds: rule.proxy_cache_seconds,
        request_headers,
    })
}

pub fn validate_hotlink(cfg: &HotlinkConfig) -> Result<HotlinkConfig> {
    if !cfg.enabled {
        return Ok(HotlinkConfig::default());
    }
    let ext = if cfg.extensions.trim().is_empty() {
        "gif|jpg|jpeg|png|bmp|webp|svg|ico|mp4|flv".to_string()
    } else {
        let cleaned: Vec<&str> = cfg
            .extensions
            .split(|c: char| c == ',' || c == '|' || c.is_whitespace())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        ensure!(
            !cleaned.is_empty() && cleaned.len() <= 32,
            "invalid hotlink extensions"
        );
        for e in &cleaned {
            ensure!(
                e.len() <= 16 && e.bytes().all(|b| b.is_ascii_alphanumeric()),
                "invalid file extension: {e}"
            );
        }
        cleaned.join("|")
    };
    let mut domains = Vec::new();
    for raw in &cfg.domains {
        let d = raw.trim().to_ascii_lowercase();
        if d.is_empty() {
            continue;
        }
        ensure!(
            !matches!(d.as_str(), "none" | "blocked" | "server_names")
                && d.len() <= 253
                && d.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'*')),
            "invalid hotlink domain: {d}"
        );
        domains.push(d);
    }
    ensure!(domains.len() <= 64, "too many hotlink domains");
    ensure!(
        matches!(cfg.reject_code, 0 | 403 | 404),
        "invalid hotlink response"
    );
    Ok(HotlinkConfig {
        reject_code: if cfg.reject_code == 404 { 404 } else { 403 },
        skip_log: cfg.skip_log,
        enabled: true,
        allow_empty_referer: cfg.allow_empty_referer,
        domains,
        extensions: ext,
    })
}

pub fn validate_ip_filter(cfg: &IpFilterConfig) -> Result<IpFilterConfig> {
    let mode = cfg.mode.trim().to_ascii_lowercase();
    if mode.is_empty() || mode == "none" {
        return Ok(IpFilterConfig {
            mode: "none".into(),
            entries: Vec::new(),
        });
    }
    ensure!(
        matches!(mode.as_str(), "allow" | "deny"),
        "ip_filter.mode must be none, allow, or deny"
    );
    ensure!(cfg.entries.len() <= 256, "too many IP filter entries");
    let mut normalized = Vec::new();
    for raw in &cfg.entries {
        let item = raw.trim();
        if item.is_empty() {
            continue;
        }
        let range = item
            .parse::<IpRange>()
            .map_err(|_| anyhow::anyhow!("invalid IP or CIDR: {item}"))?;
        normalized.push(range.to_string());
    }
    Ok(IpFilterConfig {
        mode,
        entries: normalized,
    })
}

pub fn validate_custom_headers(headers: &[CustomHeader]) -> Result<Vec<CustomHeader>> {
    ensure!(headers.len() <= 32, "too many custom headers");
    let mut out = Vec::new();
    for h in headers {
        let name = h.name.trim();
        let value = h.value.trim();
        if name.is_empty() {
            continue;
        }
        ensure!(
            name.len() <= 64 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'),
            "invalid header name: {name}"
        );
        ensure!(
            value.len() <= 512 && no_nginx_meta(value) && !value.contains('$'),
            "invalid header value for {name}"
        );
        out.push(CustomHeader {
            name: name.to_string(),
            value: value.to_string(),
        });
    }
    Ok(out)
}

/// Encodes a Basic Auth password entry (`user:{SHA}<base64>` or salted SHA-256 format)
/// compatible with Nginx `auth_basic_user_file` (`{SHA}` is natively supported by Nginx!).
pub fn build_htpasswd_entry(username: &str, password: &str) -> Result<String> {
    let user = username.trim();
    ensure!(
        !user.is_empty()
            && user.len() <= 64
            && user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')),
        "invalid Basic Auth username"
    );
    ensure!(
        password.len() >= 6 && password.len() <= 128 && !password.chars().any(char::is_control),
        "Basic Auth password must be 6-128 characters"
    );
    // Use SHA-1 {SHA} digest (natively parsed by Nginx ngx_http_auth_basic_module on all platforms).
    // Compute via ring::digest::SHA1_FOR_LEGACY_USE_ONLY so zero external `htpasswd` binary is required.
    let digest = ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, password.as_bytes());
    let b64 = base64::engine::general_purpose::STANDARD.encode(digest.as_ref());
    Ok(format!("{user}:{{SHA}}{b64}"))
}

pub fn validate_basic_auth(cfg: &BasicAuthConfig) -> Result<BasicAuthConfig> {
    if !cfg.enabled {
        return Ok(BasicAuthConfig::default());
    }
    let realm = if cfg.realm.trim().is_empty() {
        "Restricted Area".to_string()
    } else {
        let r = cfg.realm.trim();
        ensure!(
            r.len() <= 80 && no_nginx_meta(r) && !r.contains('$') && !r.eq_ignore_ascii_case("off"),
            "invalid Basic Auth realm"
        );
        r.to_string()
    };
    let path = if cfg.path.trim().is_empty() {
        "/".to_string()
    } else {
        let path = validate_location_path(&cfg.path)?;
        ensure!(
            !path.contains("//")
                && !path.contains(['?', '#', '$', '%'])
                && !path.split('/').any(|p| p == "."),
            "use a normalized path without query or escapes"
        );
        if path == "/" {
            path
        } else {
            path.trim_end_matches('/').to_owned()
        }
    };
    let entry = if !cfg.password.is_empty() {
        build_htpasswd_entry(&cfg.username, &cfg.password)?
    } else {
        ensure!(
            cfg.htpasswd_entry.contains(":{SHA}")
                && !cfg.htpasswd_entry.chars().any(char::is_control),
            "Basic Auth password is required"
        );
        cfg.htpasswd_entry.clone()
    };
    let username = entry.split(':').next().unwrap_or("").to_string();
    Ok(BasicAuthConfig {
        enabled: true,
        realm,
        path,
        username,
        password: String::new(),
        htpasswd_entry: entry,
    })
}

pub fn validate_client_max_body_size(raw: &str) -> Result<String> {
    let v = raw.trim().to_ascii_lowercase();
    if v.is_empty() {
        return Ok("64m".into());
    }
    let digits = v.trim_end_matches(['k', 'm', 'g']);
    let n: u64 = digits
        .parse()
        .map_err(|_| anyhow::anyhow!("invalid client_max_body_size: {raw}"))?;
    ensure!(
        (1..=102400).contains(&n),
        "client_max_body_size out of range"
    );
    Ok(v)
}

fn escape_nginx_regex_path(path: &str) -> String {
    let trimmed = if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    };
    let mut escaped = String::with_capacity(trimmed.len() + 8);
    for ch in trimmed.chars() {
        if matches!(
            ch,
            '.' | '+' | '*' | '?' | '^' | '$' | '(' | ')' | '[' | ']' | '|'
        ) {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

/// Emits `http`-scope `map` directives before `server {}` when Basic Auth targets a sub-path.
/// Caching the original `$uri` before rewrite/try_files prevents rewrite rules from bypassing
/// Basic Auth while allowing PHP and static locations under that path to run normally.
pub fn render_basic_auth_maps(
    out: &mut String,
    site_id: i64,
    htpasswd_path: &Path,
    basic_auth: &BasicAuthConfig,
) {
    if !basic_auth.enabled || basic_auth.htpasswd_entry.is_empty() || basic_auth.path == "/" {
        return;
    }
    let pattern = escape_nginx_regex_path(&basic_auth.path);
    let orig = format!("$armilore_auth_orig_s{site_id}");
    let file = format!("$armilore_auth_file_s{site_id}");
    let realm = format!("$armilore_auth_realm_s{site_id}");
    let user_file = htpasswd_path.display();
    writeln!(out, "map $uri {orig} {{").unwrap();
    writeln!(out, "    default \"\";").unwrap();
    writeln!(out, "    ~^{pattern}(/|$) {user_file};").unwrap();
    writeln!(out, "}}").unwrap();
    writeln!(out, "map $uri {file} {{").unwrap();
    writeln!(out, "    volatile;").unwrap();
    writeln!(out, "    default {orig};").unwrap();
    writeln!(out, "    ~^{pattern}(/|$) {user_file};").unwrap();
    writeln!(out, "}}").unwrap();
    writeln!(out, "map {file} {realm} {{").unwrap();
    writeln!(out, "    volatile;").unwrap();
    writeln!(out, "    default \"{}\";", basic_auth.realm).unwrap();
    writeln!(out, "    \"\" off;").unwrap();
    writeln!(out, "}}").unwrap();
    writeln!(out).unwrap();
}

/// Emits `server`-scope Basic Auth directives ahead of any rewrite rules.
pub fn render_server_basic_auth(
    out: &mut String,
    site_id: i64,
    htpasswd_path: &Path,
    basic_auth: &BasicAuthConfig,
) {
    if !basic_auth.enabled || basic_auth.htpasswd_entry.is_empty() {
        return;
    }
    if basic_auth.path == "/" {
        writeln!(out, "    auth_basic \"{}\";", basic_auth.realm).unwrap();
        writeln!(out, "    auth_basic_user_file {};", htpasswd_path.display()).unwrap();
    } else {
        // Force evaluation of the pre-rewrite `$uri` map before any `rewrite` / `try_files`.
        writeln!(
            out,
            "    set $armilore_auth_init_s{site_id} $armilore_auth_orig_s{site_id};"
        )
        .unwrap();
        writeln!(out, "    auth_basic $armilore_auth_realm_s{site_id};").unwrap();
        writeln!(
            out,
            "    auth_basic_user_file $armilore_auth_file_s{site_id};"
        )
        .unwrap();
    }
}

// Keep routing in the normal static, PHP or proxy location. A separate regex
// location would override PHP handling and would miss ^~ proxy prefixes.
pub fn render_hotlink_map(out: &mut String, site_id: i64, hotlink: &HotlinkConfig) {
    if !hotlink.enabled {
        return;
    }
    writeln!(out, "map $uri $armilore_hotlink_s{site_id} {{").unwrap();
    writeln!(out, "    default 0;").unwrap();
    writeln!(
        out,
        r"    ~*\.(?:{})$ $invalid_referer;",
        hotlink.extensions
    )
    .unwrap();
    writeln!(out, "}}").unwrap();
}

pub fn render_workbench_directives(
    out: &mut String,
    site_id: i64,
    proxy_rules: &[ProxyRule],
    hotlink: &HotlinkConfig,
    ip_filter: &IpFilterConfig,
    headers: &[CustomHeader],
) {
    if ip_filter.mode == "allow" && !ip_filter.entries.is_empty() {
        for entry in &ip_filter.entries {
            writeln!(out, "    allow {entry};").unwrap();
        }
        writeln!(out, "    deny all;").unwrap();
    } else if ip_filter.mode == "deny" && !ip_filter.entries.is_empty() {
        for entry in &ip_filter.entries {
            writeln!(out, "    deny {entry};").unwrap();
        }
    }

    for h in headers {
        writeln!(out, "    add_header {} \"{}\" always;", h.name, h.value).unwrap();
    }

    if hotlink.enabled && !hotlink.extensions.is_empty() {
        let mut referers = String::from("server_names");
        if hotlink.allow_empty_referer {
            referers.insert_str(0, "none blocked ");
        }
        for d in &hotlink.domains {
            let _ = write!(referers, " {d}");
        }
        writeln!(out, "    valid_referers {referers};").unwrap();
        writeln!(
            out,
            "    if ($armilore_hotlink_s{site_id}) {{ return {}; }}",
            hotlink.reject_code
        )
        .unwrap();
    }

    // A location with add_header no longer inherits parent HSTS, CORS or Alt-Svc.
    let inherited: String = out
        .lines()
        .filter(|line| line.starts_with("    add_header "))
        .map(|l| format!("    {l}\n"))
        .collect();
    for (idx, rule) in proxy_rules.iter().enumerate() {
        let host = if rule.host_header.is_empty() {
            "$host"
        } else {
            rule.host_header.as_str()
        };
        let rule_tag =
            hex::encode(&Sha256::digest(format!("{site_id}:{idx}:{}", rule.path).as_bytes())[..4]);
        writeln!(out, "    # Proxy rule #{idx} ({rule_tag})").unwrap();
        writeln!(out, "    location ^~ {} {{", rule.path).unwrap();
        if rule.group.is_empty() {
            writeln!(out, "        proxy_pass {};", rule.upstream).unwrap();
        } else {
            let scheme = if rule.upstream.starts_with("https://") {
                "https"
            } else {
                "http"
            };
            writeln!(
                out,
                "        proxy_pass {scheme}://armilore_http_{site_id}_{};",
                rule.group
            )
            .unwrap();
        }
        writeln!(out, "        proxy_http_version 1.1;").unwrap();
        writeln!(out, "        proxy_set_header Host {host};").unwrap();
        writeln!(out, "        proxy_set_header X-Real-IP $remote_addr;").unwrap();
        writeln!(
            out,
            "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;"
        )
        .unwrap();
        writeln!(out, "        proxy_set_header X-Forwarded-Proto $scheme;").unwrap();
        if rule.upstream.starts_with("https://") {
            writeln!(out, "        proxy_ssl_server_name on;").unwrap();
            if !rule.sni.is_empty() {
                writeln!(out, "        proxy_ssl_name {};", rule.sni).unwrap();
            }
        }
        if !rule.response_headers.is_empty() {
            out.push_str(&inherited);
            for h in &rule.response_headers {
                writeln!(out, "        add_header {} \"{}\" always;", h.name, h.value).unwrap();
            }
        }
        if !rule.substitutions.is_empty() {
            writeln!(
                out,
                "        proxy_set_header Accept-Encoding \"\";\n        sub_filter_once off;"
            )
            .unwrap();
            for item in &rule.substitutions {
                writeln!(out, "        sub_filter \"{}\" \"{}\";", item.from, item.to).unwrap();
            }
        }
        for header in &rule.request_headers {
            writeln!(
                out,
                "        proxy_set_header {} \"{}\";",
                header.name, header.value
            )
            .unwrap();
        }
        if rule.websocket {
            writeln!(out, "        proxy_set_header Upgrade $http_upgrade;").unwrap();
            writeln!(out, "        proxy_set_header Connection \"upgrade\";").unwrap();
        }
        if rule.proxy_cache_seconds > 0 {
            // Keep different routes and revisions separate, even on the same virtual host.
            let key = hex::encode(
                &Sha256::digest(serde_json::to_vec(rule).expect("serializable proxy rule"))[..12],
            );
            writeln!(out, "        proxy_cache armilore_proxy_{site_id};").unwrap();
            let variant = match rule.cache_key.as_str() {
                "language" => ":$http_accept_language",
                "device" => ":$http_user_agent",
                _ => "",
            };
            writeln!(
                out,
                "        proxy_cache_key \"{key}:$scheme:$http_host:$server_port:$request_uri{variant}\";"
            )
            .unwrap();
            writeln!(
                out,
                "        proxy_cache_valid 200 {}s;",
                rule.proxy_cache_seconds
            )
            .unwrap();
            writeln!(out, "        proxy_cache_lock on;").unwrap();
            writeln!(
                out,
                "        proxy_cache_bypass $armilore_proxy_skip_{site_id};"
            )
            .unwrap();
            writeln!(
                out,
                "        proxy_no_cache $armilore_proxy_skip_{site_id} $upstream_http_set_cookie;"
            )
            .unwrap();
        }
        if rule.cache_seconds > 0 {
            writeln!(out, "        expires {}s;", rule.cache_seconds).unwrap();
        }
        writeln!(out, "    }}").unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_editor_accepts_location_rules_and_validates_proxy_cache_inputs() {
        validate_rewrite("location / { try_files $uri /index.html; }").unwrap();
        assert!(validate_rewrite("location / { return 404;").is_err());
        assert!(validate_rewrite("location / { proxy_pass http://example.com; }").is_err());
        let mut rule: ProxyRule = serde_json::from_value(json!({
            "path":"/api/", "upstream":"http://127.0.0.1:9001",
            "proxy_cache_seconds":60, "request_headers":[{"name":"X-App","value":"site"}]
        }))
        .unwrap();
        let validate =
            |r: &ProxyRule| validate_proxy_rule(r, super::super::nginx::normalize_upstream);
        validate(&rule).unwrap();
        rule.request_headers[0].name = "Host".into();
        assert!(validate(&rule).is_err());
        rule.request_headers[0].name = "Authorization".into();
        assert!(validate(&rule).is_err());
        rule.proxy_cache_seconds = 0;
        validate(&rule).unwrap();
    }

    #[test]
    fn validates_rewrite_presets_hotlink_ip_filter_and_htpasswd() {
        assert!(
            rewrite_snippet("php", "wordpress")
                .unwrap()
                .contains("xmlrpc.php")
        );
        assert!(
            rewrite_snippet("php", "thinkphp")
                .unwrap()
                .contains("index.php?s=")
        );
        assert!(rewrite_snippet("static", "wordpress").is_err());

        let hl = validate_hotlink(&HotlinkConfig {
            enabled: true,
            allow_empty_referer: true,
            domains: vec!["*.example.com".into()],
            extensions: "png,jpg,webp".into(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(hl.extensions, "png|jpg|webp");

        let ipf = validate_ip_filter(&IpFilterConfig {
            mode: "allow".into(),
            entries: vec!["10.0.0.0/8".into(), "192.168.1.5".into()],
        })
        .unwrap();
        assert_eq!(ipf.entries.len(), 2);
        assert!(
            validate_ip_filter(&IpFilterConfig {
                mode: "deny".into(),
                entries: vec!["1.2.3.4; evil".into()],
            })
            .is_err()
        );

        let entry = build_htpasswd_entry("ops", "SecretPass123").unwrap();
        assert!(entry.starts_with("ops:{SHA}"));
    }
}
