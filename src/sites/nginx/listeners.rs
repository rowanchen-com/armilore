//! Domain rows describe one virtual host. Nginx resolves the protocol per
//! listening socket, so all names sharing a port must agree about TLS.
use super::{SiteOptions, normalize_site_domain};
use crate::catalog::web::Listeners;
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

pub(super) fn validate(options: &mut SiteOptions, primary: &str, managed: bool) -> Result<()> {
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
    // Managed sites are checked against the selected engine before saving and
    // rendering. During normalization we only know the domain rows.
    Plan::binding_ports(options, (!managed).then(Listeners::default))?;
    Ok(())
}

pub(crate) struct Plan(BTreeMap<u16, bool>, Listeners);

impl Plan {
    #[cfg(test)]
    fn from_options(opts: &SiteOptions) -> Result<Self> {
        Self::for_engine(opts, Listeners::default())
    }

    fn binding_ports(opts: &SiteOptions, engine: Option<Listeners>) -> Result<BTreeMap<u16, bool>> {
        let mut ports = BTreeMap::new();
        for row in &opts.bindings {
            let port = row.port;
            ensure!(port != 0, "port must be between 1 and 65535");
            if let Some(engine) = engine {
                ensure!(
                    port != engine.http_port || !row.ssl,
                    "port {port} requires HTTP"
                );
                ensure!(
                    port != engine.https_port || row.ssl,
                    "port {port} requires HTTPS"
                );
            }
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
        Ok(ports)
    }

    pub(crate) fn for_engine(opts: &SiteOptions, engine: Listeners) -> Result<Self> {
        let mut ports = Self::binding_ports(opts, Some(engine))?;
        if ports.is_empty() {
            ports.insert(engine.http_port, false);
        }
        if opts.certificate_id.is_some() {
            if ports.contains_key(&engine.http_port) {
                ports.insert(engine.https_port, true);
            } else if !ports.values().any(|ssl| *ssl) {
                // Applying a certificate to a custom-port-only site upgrades
                // those sockets in place instead of opening an unrelated port.
                for ssl in ports.values_mut() {
                    *ssl = true;
                }
            }
        }
        Ok(Self(ports, engine))
    }

    pub(crate) fn listens(&self, port: u16) -> bool {
        self.0.contains_key(&port)
    }

    pub(crate) fn listens_http(&self, opts: &SiteOptions, domain: &str, port: u16) -> bool {
        self.0.get(&port) == Some(&false)
            && (opts.bindings.is_empty()
                || opts
                    .bindings
                    .iter()
                    .any(|row| row.domain == domain && row.port == port))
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

    // Keep host-specific targets. Never send a name to a port which is bound
    // only to a different alias, even when both share one server block.
    fn custom_tls(&self, ports: &BTreeSet<u16>) -> Option<u16> {
        ports
            .iter()
            .copied()
            .find(|p| *p != self.1.https_port && self.0[p])
    }

    fn tls_suffix(port: u16) -> String {
        if port == 443 {
            String::new()
        } else {
            format!(":{port}")
        }
    }

    fn redirect_suffix(&self, ports: &BTreeSet<u16>, id: i64, use_map: bool) -> Option<String> {
        let custom = self.custom_tls(ports);
        if ports.contains(&self.1.https_port) {
            if use_map && let Some(port) = custom {
                return Some(format!("$armilore_redirect_port_{id}_{port}"));
            }
            return Some(Self::tls_suffix(self.1.https_port));
        }
        custom.map(Self::tls_suffix)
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
            if row.port == self.1.http_port && opts.certificate_id.is_some() {
                ports.insert(self.1.https_port);
            }
        }
        if opts.redirect_map && opts.force_https {
            let mut mapped = BTreeSet::new();
            for ports in hosts.values().filter(|ports| {
                ports.contains(&self.1.https_port) && ports.iter().any(|p| !self.0[p])
            }) {
                if let Some(port) = self.custom_tls(ports)
                    && mapped.insert(port)
                {
                    writeln!(out,"map $armilore_custom_port_redirect $armilore_redirect_port_{id}_{port} {{ default \"{}\"; 1 \"{}\"; }}", Self::tls_suffix(self.1.https_port), Self::tls_suffix(port)).unwrap();
                }
            }
        }
        if hosts.values().all(|ports| ports.len() == self.0.len()) {
            return Ok(false);
        }
        writeln!(out, "map \"$server_port:$host\" $armilore_binding_{id} {{").unwrap();
        writeln!(out, "    default deny;").unwrap();
        for (host, ports) in hosts {
            let tls = self.redirect_suffix(&ports, id, opts.redirect_map);
            for port in ports {
                let key = if host.contains('*') {
                    let pattern = host.replace('.', r"\.").replace('*', ".+");
                    format!("~^{port}:{pattern}$")
                } else {
                    format!("{port}:{host}")
                };
                let action = if opts.force_https && !self.0[&port] {
                    let suffix = tls.as_deref().ok_or_else(|| {
                        anyhow::anyhow!("bind an HTTPS port for {host} before forcing HTTPS")
                    })?;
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
        let wildcard = self.1.bind_host == std::net::Ipv4Addr::UNSPECIFIED;
        let address = |port: u16| {
            if wildcard {
                port.to_string()
            } else {
                std::net::SocketAddr::new(self.1.bind_host, port).to_string()
            }
        };
        if tls {
            for port in self.quic(opts) {
                writeln!(out, "    listen {} quic;", address(port)).unwrap();
                if wildcard && opts.ipv6 {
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
            writeln!(out, "    listen {}{protocol}{default};", address(port)).unwrap();
            if wildcard && opts.ipv6 {
                writeln!(out, "    listen [::]:{port}{protocol}{default};").unwrap();
            }
        }
    }

    pub(super) fn redirect(&self, out: &mut String, id: i64, use_map: bool) {
        if !self.0.values().any(|ssl| !ssl) {
            return;
        }
        let Some(suffix) = self.redirect_suffix(&self.ports().collect(), id, use_map) else {
            return;
        };
        writeln!(
            out,
            "    if ($scheme = http) {{ return 308 https://$host{suffix}$request_uri; }}"
        )
        .unwrap();
    }

    fn check_peer(&self, default: bool, peer: &SiteOptions, name: &str) -> Result<()> {
        let other = Self::for_engine(peer, self.1)?;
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
    engine: Listeners,
) -> Result<()> {
    if !site.enabled || !site.custom_config.is_empty() {
        return Ok(());
    }
    let opts: SiteOptions = serde_json::from_value(site.spec.clone())?;
    let stream = site.site_type == "stream";
    let plan = if stream {
        Plan(BTreeMap::new(), engine)
    } else {
        Plan::for_engine(&opts, engine)?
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
    let engines: BTreeMap<_, _> = crate::catalog::web::providers(state, None, None)?
        .into_iter()
        .map(|provider| (provider.id, provider.listeners))
        .collect();
    let active = site.spec["provider_install_id"].as_i64();
    // The engine's fallback servers reserve both TCP ports even before any
    // website has been published. A stream cannot share those HTTP sockets.
    for (&id, &other) in &engines {
        if !stream && (Some(id) == active || !engine.overlaps(other)) {
            continue;
        }
        for port in [other.http_port, other.https_port] {
            ensure!(
                !tcp.contains(&port),
                "TCP port {port} is reserved by a web engine"
            );
        }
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
            } else if stream || row.get::<_,Option<i64>>(3)? != active {
                // A TCP/UDP listener can only be shared by vhosts of one master.
                let id = row.get::<_,Option<i64>>(3)?;
                let settings = id.and_then(|id| engines.get(&id)).copied().unwrap_or_default();
                if !stream && !engine.overlaps(settings) {
                    continue;
                }
                let peer = Plan::for_engine(&other, settings)?;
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
    fn engine_address_and_ports_drive_redirects_and_alias_challenges() {
        let engine = Listeners {
            http_port: 8080,
            https_port: 9443,
            bind_host: "127.0.0.1".parse().unwrap(),
        };
        let mut opts = SiteOptions::parse(
            &json!({"provider_install_id":7,"certificate_id":2,"force_https":true,
            "ipv6":true,"aliases":["b.test"],"bindings":[
                {"domain":"a.test","port":8080},
                {"domain":"a.test","port":443,"ssl":true},
                {"domain":"b.test","port":8080},
                {"domain":"b.test","port":80}
            ]}),
            "a.test",
            "static",
        )
        .unwrap();
        opts.redirect_map = true;
        let plan = Plan::for_engine(&opts, engine).unwrap();
        assert!(!plan.listens_http(&opts, "a.test", 80));
        assert!(plan.listens_http(&opts, "b.test", 80));
        let mut cfg = String::new();
        assert!(plan.render_bindings(&mut cfg, 7, &opts).unwrap());
        plan.render(&mut cfg, &opts, false);
        plan.render(&mut cfg, &opts, true);
        assert!(cfg.contains("listen 127.0.0.1:8080;"));
        assert!(cfg.contains("listen 127.0.0.1:9443 ssl;"));
        assert!(!cfg.contains("listen [::]"));
        assert!(cfg.contains(r#"default ":9443"; 1 "";"#));
        assert!(cfg.contains("80:b.test https://$host:9443$request_uri;"));
    }

    #[test]
    fn unbound_names_follow_the_engine_and_explicit_protocol_overrides_are_checked() {
        let engine = Listeners {
            http_port: 8080,
            https_port: 8443,
            bind_host: "::1".parse().unwrap(),
        };
        let opts = SiteOptions::parse(&json!({"certificate_id":1}), "a.test", "static").unwrap();
        let plan = Plan::for_engine(&opts, engine).unwrap();
        let mut cfg = String::new();
        plan.render(&mut cfg, &opts, false);
        plan.render(&mut cfg, &opts, true);
        plan.redirect(&mut cfg, 1, false);
        assert!(cfg.contains("listen [::1]:8080;"));
        assert!(cfg.contains("listen [::1]:8443 ssl;"));
        assert!(cfg.contains("https://$host:8443$request_uri"));
        for (port, ssl) in [(8080, true), (8443, false)] {
            let spec = json!({"provider_install_id":1, "certificate_id":1,
                "bindings":[{"domain":"a.test","port":port,"ssl":ssl}]});
            let invalid = SiteOptions::parse(&spec, "a.test", "static").unwrap();
            assert!(Plan::for_engine(&invalid, engine).is_err());
        }
    }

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
        plan.redirect(&mut cfg, 42, false);
        assert_eq!(cfg.matches("listen ").count(), 4);
        assert!(cfg.contains("listen 8080;"));
        assert!(cfg.contains("listen [::]:8443 ssl;"));
        assert!(cfg.contains("https://$host:8443$request_uri"));
    }

    #[test]
    fn redirect_selection_is_scoped_to_the_bound_name() {
        let mut opts = SiteOptions::parse(
            &json!({"certificate_id":2,"force_https":true,"aliases":["b.test"],"bindings":[
                {"domain":"a.test","port":80},
                {"domain":"a.test","port":8443,"ssl":true},
                {"domain":"b.test","port":80}
            ]}),
            "a.test",
            "static",
        )
        .unwrap();
        let plan = Plan::from_options(&opts).unwrap();
        let mut cfg = String::new();
        plan.render_bindings(&mut cfg, 7, &opts).unwrap();
        assert!(!cfg.contains("armilore_custom_port_redirect"));
        cfg.clear();
        opts.redirect_map = true;
        plan.render_bindings(&mut cfg, 7, &opts).unwrap();
        assert!(cfg.contains("map $armilore_custom_port_redirect $armilore_redirect_port_7_8443"));
        assert!(cfg.contains("80:a.test https://$host$armilore_redirect_port_7_8443$request_uri;"));
        assert!(cfg.contains("80:b.test https://$host$request_uri;"));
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
