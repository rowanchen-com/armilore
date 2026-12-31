//! Per-site FastCGI response cache. Only exact public request targets can hit a cache entry.
use super::nginx::{NginxPaths, SiteOptions};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs;

#[derive(Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct PageCache {
    pub enabled: bool,
    ttl_seconds: u32,
    max_size_mb: u32,
    paths: Vec<String>,
    generation: u64,
}

impl Default for PageCache {
    fn default() -> Self {
        Self {
            enabled: false,
            ttl_seconds: 60,
            max_size_mb: 128,
            paths: vec!["/".into()],
            generation: 0,
        }
    }
}

impl SiteOptions {
    pub(super) fn active_cache(&self, kind: &str) -> Option<&PageCache> {
        (kind == "php"
            && self.page_cache.enabled
            && !self.maintenance.enabled
            && !self.basic_auth.enabled)
            .then_some(&self.page_cache)
    }
}

impl PageCache {
    pub(super) fn validate(&mut self) -> Result<()> {
        ensure!(
            (1..=3600).contains(&self.ttl_seconds),
            "cache lifetime must be 1–3600 seconds"
        );
        ensure!(
            (16..=1024).contains(&self.max_size_mb),
            "cache size must be 16–1024 MiB"
        );
        ensure!(
            (1..=32).contains(&self.paths.len()),
            "list 1–32 public cache paths"
        );
        let mut seen = HashSet::new();
        for path in &mut self.paths {
            *path = path.trim().to_owned();
            ensure!(
                path.len() <= 240
                    && path.starts_with('/')
                    && !path.contains("//")
                    && (path == "/"
                        || path[1..].trim_end_matches('/').split('/').all(|segment| {
                            !segment.is_empty()
                                && !segment.starts_with('.')
                                && segment
                                    .bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                        })),
                "use exact public URL paths without query strings or wildcards"
            );
            ensure!(
                seen.insert(path.as_str()),
                "duplicate page cache path: {path}"
            );
        }
        Ok(())
    }

    pub(super) fn render_zone(&self, out: &mut String, id: i64, paths: &NginxPaths) -> Result<()> {
        let dir = paths.cache_dir.join(format!("site-{id}"));
        let path = dir.to_string_lossy();
        ensure!(
            !path
                .chars()
                .any(|ch| ch.is_control() || matches!(ch, '"' | '$' | '\\' | ';' | '{' | '}')),
            "invalid page cache directory"
        );
        writeln!(out, "fastcgi_cache_path \"{path}\" levels=1:2 keys_zone=armilore_page_{id}:1m inactive={}s max_size={}m use_temp_path=off;", self.ttl_seconds.max(300), self.max_size_mb).unwrap();
        // $request_uri is the original, case-sensitive URI including query parameters,
        // even after an internal redirect to index.php. Any non-empty suffix bypasses.
        writeln!(out, "map \"$request_method:$request_uri:$http_cookie$http_authorization$http_range$http_pragma$http_cache_control$http_transfer_encoding$content_length$http_x_http_method_override$http_x_original_url$http_x_rewrite_url$http_x_forwarded_host\" $armilore_skip_{id} {{").unwrap();
        out.push_str("    default 1;\n");
        for path in &self.paths {
            writeln!(out, "    ~^(?:GET|HEAD):{}:$ 0;", path.replace('.', "[.]")).unwrap();
        }
        writeln!(
            out,
            "}}\nmap \"$upstream_status:$upstream_http_set_cookie\" $armilore_no_store_{id} {{"
        )
        .unwrap();
        out.push_str("    default 1;\n    \"200:\" 0;\n}\n");
        Ok(())
    }

    pub(super) fn render_fastcgi(&self, out: &mut String, id: i64) {
        writeln!(out, "        fastcgi_cache armilore_page_{id};").unwrap();
        writeln!(out, "        fastcgi_cache_key \"armilore:{id}:{}:$scheme:$request_method:$http_host:$server_port:$request_uri\";", self.generation).unwrap();
        writeln!(
            out,
            "        fastcgi_cache_valid 200 {}s;",
            self.ttl_seconds
        )
        .unwrap();
        out.push_str(
            "        fastcgi_cache_lock on;\n        fastcgi_hide_header X-Armilore-Cache;\n",
        );
        writeln!(out, "        fastcgi_cache_bypass $armilore_skip_{id};").unwrap();
        writeln!(
            out,
            "        fastcgi_no_cache $armilore_skip_{id} $armilore_no_store_{id};"
        )
        .unwrap();
    }
}

/// The master creates and manages the worker-owned leaf. It must never follow
/// a link here when fixing directory permissions during a configuration test.
pub(super) fn prepare_directory(paths: &NginxPaths, id: i64, proxy: bool) -> Result<()> {
    let root = &paths.cache_dir;
    ensure!(
        !root.parent().is_some_and(|parent| parent.is_symlink()),
        "invalid server directory"
    );
    fs::create_dir_all(root)?;
    ensure!(root.symlink_metadata()?.is_dir(), "invalid page cache root");
    let folder = if proxy {
        format!("proxy-{id}")
    } else {
        format!("site-{id}")
    };
    match root.join(folder).symlink_metadata() {
        Ok(meta) => ensure!(meta.is_dir(), "invalid page cache directory"),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    Ok(())
}

/// Only retire a directory previously referenced by our own vhost. A cache
/// invalidation leaves the live directory alone. Retiring it is appropriate
/// only after the vhost is gone or has stopped using this cache zone.
pub(super) async fn retire(paths: &NginxPaths, id: i64, previous: Option<&[u8]>, proxy: bool) {
    let root = &paths.cache_dir;
    let dir = root.join(if proxy {
        format!("proxy-{id}")
    } else {
        format!("site-{id}")
    });
    let prefix = if proxy {
        format!(
            "proxy_cache_path \"{}\" levels=1:2 keys_zone=armilore_proxy_{id}:",
            dir.display()
        )
    } else {
        format!(
            "fastcgi_cache_path \"{}\" levels=1:2 keys_zone=armilore_page_{id}:",
            dir.display()
        )
    };
    if !previous
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .is_some_and(|cfg| cfg.lines().any(|line| line.starts_with(&prefix)))
        || root.parent().is_some_and(|parent| parent.is_symlink())
        || !root.symlink_metadata().is_ok_and(|m| m.is_dir())
        || !dir.symlink_metadata().is_ok_and(|m| m.is_dir())
    {
        return;
    }
    let retired = root.join(format!(".retired-{id}-{}", uuid::Uuid::new_v4().simple()));
    if let Err(err) = crate::ops::rename_exclusive(&dir, &retired) {
        tracing::warn!("cannot retire the cache of site {id}: {err}");
        return;
    }
    if let Err(err) = tokio::fs::remove_dir_all(&retired).await {
        tracing::warn!(
            "cannot remove retired site cache {}: {err}",
            retired.display()
        );
    }
}
