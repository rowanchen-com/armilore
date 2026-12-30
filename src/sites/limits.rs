//! A site owns its counters, even when several domains share the same Nginx.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::fmt::Write;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct RateLimitConfig {
    pub enabled: bool,
    pub req_per_sec: u32,
    pub burst: u32,
    pub conn_limit: u32,
    pub site_conn_limit: u32,
    pub rate_kib: u32,
}

impl RateLimitConfig {
    pub fn validate(&self) -> Result<()> {
        if !self.enabled {
            return Ok(());
        }
        ensure!(
            self.req_per_sec > 0
                || self.conn_limit > 0
                || self.site_conn_limit > 0
                || self.rate_kib > 0,
            "set at least one traffic limit or disable limits"
        );
        ensure!(
            self.burst == 0 || self.req_per_sec > 0,
            "burst requires a request rate"
        );
        ensure!(
            self.conn_limit <= 65535 && self.site_conn_limit <= 65535,
            "concurrent request limits cannot exceed 65535"
        );
        ensure!(
            self.req_per_sec <= 1_000_000 && self.rate_kib <= 1_000_000 && self.burst <= 1_000_000,
            "request rate, burst and transfer rate cannot exceed 1000000"
        );
        Ok(())
    }

    // Empty keys keep certificate validation outside the traffic counters.
    fn key(out: &mut String, key: &str, value: &str) {
        writeln!(out, "map $uri {key} {{").unwrap();
        writeln!(
            out,
            r#"    ~^/\.well-known/acme-challenge/[a-zA-Z0-9_-]+$ "";"#
        )
        .unwrap();
        writeln!(out, "    default {value};").unwrap();
        writeln!(out, "}}").unwrap();
    }

    pub fn render_zones(&self, out: &mut String, id: i64) {
        if !self.enabled {
            return;
        }
        let ip = format!("$armilore_ip_s{id}");
        if self.req_per_sec > 0 || self.conn_limit > 0 {
            Self::key(out, &ip, "$binary_remote_addr");
        }
        if self.req_per_sec > 0 {
            writeln!(
                out,
                "limit_req_zone {ip} zone=armilore_req_s{id}:1m rate={}r/s;",
                self.req_per_sec
            )
            .unwrap();
        }
        if self.conn_limit > 0 {
            writeln!(out, "limit_conn_zone {ip} zone=armilore_conn_s{id}:1m;").unwrap();
        }
        if self.site_conn_limit > 0 {
            let site = format!("$armilore_site_s{id}");
            Self::key(out, &site, "$server_name");
            writeln!(out, "limit_conn_zone {site} zone=armilore_all_s{id}:1m;").unwrap();
        }
    }

    pub fn render_server(&self, out: &mut String, id: i64) {
        if !self.enabled {
            return;
        }
        if self.req_per_sec > 0 {
            write!(out, "    limit_req zone=armilore_req_s{id}").unwrap();
            if self.burst > 0 {
                write!(out, " burst={} nodelay", self.burst).unwrap();
            }
            writeln!(out, ";\n    limit_req_status 429;").unwrap();
        }
        if self.conn_limit > 0 {
            writeln!(
                out,
                "    limit_conn armilore_conn_s{id} {};",
                self.conn_limit
            )
            .unwrap();
        }
        if self.site_conn_limit > 0 {
            writeln!(
                out,
                "    limit_conn armilore_all_s{id} {};",
                self.site_conn_limit
            )
            .unwrap();
        }
        if self.conn_limit > 0 || self.site_conn_limit > 0 {
            writeln!(out, "    limit_conn_status 429;").unwrap();
        }
        if self.rate_kib > 0 {
            writeln!(out, "    limit_rate {}k;", self.rate_kib).unwrap();
            writeln!(out, "    proxy_ignore_headers X-Accel-Limit-Rate;").unwrap();
            writeln!(out, "    fastcgi_ignore_headers X-Accel-Limit-Rate;").unwrap();
        }
    }
}
