//! Domain rows describe one virtual host. Nginx resolves the protocol per
//! listening socket, so all names sharing a port must agree about TLS.
use super::{SiteOptions, normalize_site_domain};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Binding {
    domain: String,
    pub(crate) port: u16,
    #[serde(default)]
    ssl: bool,
}

pub(super) fn validate(options: &mut SiteOptions, primary: &str) -> Result<()> {
    if options.bindings.is_empty() {
        return Ok(());
    }
    ensure!(options.bindings.len() <= 65, "too many domain bindings");
    let mut pairs = BTreeSet::new();
    let mut names = Vec::new();
    for row in &mut options.bindings {
        row.domain = normalize_site_domain(&row.domain)?;
        ensure!(
            pairs.insert((row.domain.clone(), row.port)),
            "duplicate domain and port: {}:{}",
            row.domain,
            row.port
        );
        if !names.contains(&row.domain) {
            names.push(row.domain.clone());
        }
    }
    ensure!(
        names[0] == primary,
        "the first domain binding must match the primary domain"
    );
    ensure!(
        names[1..] == options.aliases,
        "domain bindings and aliases disagree"
    );
    Plan::from_options(options)?;
    Ok(())
}

pub(crate) struct Plan(BTreeMap<u16, bool>);

impl Plan {
    pub(crate) fn from_options(opts: &SiteOptions) -> Result<Self> {
        let mut ports = BTreeMap::new();
        if opts.bindings.is_empty() {
            ports.insert(80, false);
        }
        for row in &opts.bindings {
            let port = row.port;
            ensure!(port != 0, "port must be between 1 and 65535");
            ensure!(port != 80 || !row.ssl, "port 80 requires HTTP");
            ensure!(port != 443 || row.ssl, "port 443 requires HTTPS");
            ensure!(
                !row.ssl || opts.certificate_id.is_some(),
                "HTTPS requires a certificate"
            );
            if let Some(ssl) = ports.insert(port, row.ssl) {
                ensure!(
                    ssl == row.ssl,
                    "port {port} cannot serve both HTTP and HTTPS"
                );
            }
        }
        if opts.certificate_id.is_some() {
            if ports.contains_key(&80) {
                ports.insert(443, true);
            } else if !ports.values().any(|ssl| *ssl) {
                // Applying a certificate to a custom-port-only site upgrades
                // those sockets in place instead of opening an unrelated port.
                for ssl in ports.values_mut() {
                    *ssl = true;
                }
            }
        }
        Ok(Self(ports))
    }

    pub(crate) fn listens(&self, port: u16) -> bool {
        self.0.contains_key(&port)
    }

    pub(crate) fn ports(&self) -> impl Iterator<Item = u16> + '_ {
        self.0.keys().copied()
    }

    pub(crate) fn quic(&self, opts: &SiteOptions) -> impl Iterator<Item = u16> + '_ {
        let enabled = opts.ssl_policy.http3 && opts.certificate_id.is_some();
        self.0
            .iter()
            .filter_map(move |(&port, &ssl)| (enabled && ssl).then_some(port))
    }

    // A shared server_name directive otherwise exposes every alias on every
    // socket. Only emit a map when the rows describe different port sets.
    pub(super) fn render_bindings(
        &self,
        out: &mut String,
        id: i64,
        opts: &SiteOptions,
    ) -> Result<bool> {
        let mut hosts = BTreeMap::<&str, BTreeSet<u16>>::new();
        for row in &opts.bindings {
            let ports = hosts.entry(&row.domain).or_default();
            ports.insert(row.port);
            if row.port == 80 && opts.certificate_id.is_some() {
                ports.insert(443);
            }
        }
        if hosts.values().all(|ports| ports.len() == self.0.len()) {
            return Ok(false);
        }
        writeln!(out, "map \"$server_port:$host\" $armilore_binding_{id} {{").unwrap();
        writeln!(out, "    default deny;").unwrap();
        for (host, ports) in hosts {
            let tls = ports
                .iter()
                .copied()
                .find(|p| *p == 443)
                .or_else(|| ports.iter().copied().find(|p| self.0[p]));
            for port in ports {
                let key = if host.contains('*') {
                    let pattern = host.replace('.', r"\.").replace('*', ".+");
                    format!("~^{port}:{pattern}$")
                } else {
                    format!("{port}:{host}")
                };
                let action = if opts.force_https && !self.0[&port] {
                    let target = tls.ok_or_else(|| {
                        anyhow::anyhow!("bind an HTTPS port for {host} before forcing HTTPS")
                    })?;
                    let suffix = if target == 443 {
                        String::new()
                    } else {
                        format!(":{target}")
                    };
                    format!("https://$host{suffix}$request_uri")
                } else {
                    "pass".into()
                };
                writeln!(out, "    {key} {action};").unwrap();
            }
        }
        writeln!(out, "}}").unwrap();
        Ok(true)
    }

    pub(super) fn render(&self, out: &mut String, opts: &SiteOptions, tls: bool) {
        if tls {
            for port in self.quic(opts) {
                writeln!(out, "    listen {port} quic;").unwrap();
                if opts.ipv6 {
                    writeln!(out, "    listen [::]:{port} quic;").unwrap();
                }
            }
            if self.quic(opts).next().is_some() {
                writeln!(
                    out,
                    "    add_header Alt-Svc 'h3=\":$server_port\"; ma=86400' always;"
                )
                .unwrap();
            }
        }
        let protocol = if tls { " ssl" } else { "" };
        let default = if opts.default_server {
            " default_server"
        } else {
            ""
        };
        for (&port, &ssl) in &self.0 {
            if ssl != tls {
                continue;
            }
            writeln!(out, "    listen {port}{protocol}{default};").unwrap();
            if opts.ipv6 {
                writeln!(out, "    listen [::]:{port}{protocol}{default};").unwrap();
            }
        }
    }

    pub(super) fn redirect(&self, out: &mut String) {
        if !self.0.values().any(|ssl| !ssl) {
            return;
        }
        let Some(port) = self
            .ports()
            .find(|p| *p == 443)
            .or_else(|| self.0.iter().find_map(|(&p, &tls)| tls.then_some(p)))
        else {
            return;
        };
        let suffix = if port == 443 {
            String::new()
        } else {
            format!(":{port}")
        };
        writeln!(
            out,
            "    if ($scheme = http) {{ return 308 https://$host{suffix}$request_uri; }}"
        )
        .unwrap();
    }

    fn check_peer(&self, default: bool, peer: &SiteOptions, name: &str) -> Result<()> {
        let other = Self::from_options(peer)?;
        for (port, ssl) in &self.0 {
            if let Some(other_ssl) = other.0.get(port) {
                ensure!(
                    other_ssl == ssl,
                    "port {port} uses a different protocol on {name}"
                );
                ensure!(
                    !(default && peer.default_server),
                    "port {port} already has a default site: {name}"
                );
            }
        }
        Ok(())
    }
}

pub(crate) fn check_active(
    state: &crate::state::AppState,
    site: &crate::sites::apply::Site,
) -> Result<()> {
    if !site.enabled || !site.custom_config.is_empty() {
        return Ok(());
    }
    let opts: SiteOptions = serde_json::from_value(site.spec.clone())?;
    let stream = site.site_type == "stream";
    let plan = if stream {
        Plan(BTreeMap::new())
    } else {
        Plan::from_options(&opts)?
    };
    let tcp: BTreeSet<_> = if stream && !opts.stream_udp {
        opts.stream_ports.iter().copied().collect()
    } else {
        plan.ports().collect()
    };
    let udp: BTreeSet<_> = if stream && opts.stream_udp {
        opts.stream_ports.iter().copied().collect()
    } else {
        plan.quic(&opts).collect()
    };
    for port in crate::firewall::panel_ports(state)? {
        ensure!(!tcp.contains(&port), "port {port} belongs to the panel");
    }
    state.db.with_conn(|c| {
        let mut q = c.prepare("SELECT primary_domain, site_type, spec_json, json_extract(spec_json,'$.provider_install_id') FROM websites WHERE enabled=1 AND id<>?1 AND custom_config=''")?;
        let mut rows = q.query([site.id])?;
        while let Some(row) = rows.next()? {
            let name:String = row.get(0)?;
            let kind:String = row.get(1)?;
            let other: SiteOptions = serde_json::from_str(&row.get::<_, String>(2)?)?;
            if kind == "stream" {
                let ports = if other.stream_udp { &udp } else { &tcp };
                for port in &other.stream_ports {
                    ensure!(!ports.contains(port), "port {port} is already used by {name}");
                }
            } else if stream || row.get::<_,Option<i64>>(3)? != site.spec["provider_install_id"].as_i64() {
                // A TCP/UDP listener can only be shared by vhosts of one master.
                let peer = Plan::from_options(&other)?;
                for port in peer.ports() {
                    ensure!(!tcp.contains(&port), "TCP port {port} is already used by {name}");
                }
                for port in peer.quic(&other) {
                    ensure!(!udp.contains(&port), "UDP port {port} is already used by {name}");
                }
            } else {
                plan.check_peer(opts.default_server, &other, &name)?;
            }
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_and_ports_are_deduplicated_independently() {
        let mut spec = json!({"aliases":["www.example.org"], "ipv6":true, "certificate_id":2, "bindings":[
            {"domain":"EXAMPLE.org.","port":8080},
            {"domain":"example.org","port":8443,"ssl":true},
            {"domain":"www.example.org","port":8443,"ssl":true}
        ]});
        let opts = SiteOptions::for_save(&mut spec, "example.org", "static").unwrap();
        assert_eq!(spec["bindings"][0]["domain"], "example.org");
        let plan = Plan::from_options(&opts).unwrap();
        let mut cfg = String::new();
        assert!(plan.render_bindings(&mut cfg, 42, &opts).unwrap());
        assert!(cfg.contains("8080:example.org pass;"));
        assert!(cfg.contains("8443:www.example.org pass;"));
        assert!(!cfg.contains("8080:www.example.org"));
        plan.render(&mut cfg, &opts, false);
        plan.render(&mut cfg, &opts, true);
        plan.redirect(&mut cfg);
        assert_eq!(cfg.matches("listen ").count(), 4);
        assert!(cfg.contains("listen 8080;"));
        assert!(cfg.contains("listen [::]:8443 ssl;"));
        assert!(cfg.contains("https://$host:8443$request_uri"));
    }

    #[test]
    fn reject_ambiguous_sockets_and_invalid_endpoints() {
        for rows in [
            json!([{"domain":"test.org","port":0}]),
            json!([{"domain":"test.org","port":65536}]),
            json!([{"domain":"test.org","port":80,"ssl":true}]),
            json!([{"domain":"test.org","port":443}]),
            json!([{"domain":"other.org","port":80}]),
            json!([{"domain":"test.org","port":81},{"domain":"TEST.org.","port":81}]),
            json!([{"domain":"test.org","port":81},{"domain":"alias.org","port":81,"ssl":true}]),
        ] {
            let aliases: Vec<_> = if rows[1]["domain"] == "alias.org" {
                vec!["alias.org"]
            } else {
                vec![]
            };
            let spec = json!({"certificate_id":2,"aliases":aliases,"bindings":rows});
            assert!(SiteOptions::parse(&spec, "test.org", "static").is_err());
        }
        let spec = json!({"bindings":[{"domain":"test.org","port":8443,"ssl":true}]});
        assert!(SiteOptions::parse(&spec, "test.org", "static").is_err());
    }

    #[test]
    fn certificate_on_standard_http_adds_443_but_custom_port_upgrades_in_place() {
        let standard =
            SiteOptions::parse(&json!({"certificate_id":8}), "a.test", "static").unwrap();
        let plan = Plan::from_options(&standard).unwrap();
        assert_eq!(plan.0, BTreeMap::from([(80, false), (443, true)]));
        let mut spec = json!({"bindings":[{"domain":"b.test","port":9000}]});
        let plain = SiteOptions::parse(&spec, "b.test", "static").unwrap();
        spec["certificate_id"] = json!(8);
        let tls = SiteOptions::parse(&spec, "b.test", "static").unwrap();
        let plan = Plan::from_options(&tls).unwrap();
        assert_eq!(plan.0, BTreeMap::from([(9000, true)]));
        assert!(plan.check_peer(false, &plain, "a.test").is_err());
        assert!(plan.check_peer(false, &standard, "c.test").is_ok());
    }
}
