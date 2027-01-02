//! Only manage our own live DNAT restrictions. Never accept traffic on behalf
//! of another firewall or flush an existing Docker chain.
use super::{Host, Operator, backend, management};
use crate::host::{checked_host, run_host};
use anyhow::{Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) async fn policy(host: &Host) -> String {
    let result = match host.manager {
        "ufw" => run_host("ufw", &["status", "verbose"])
            .await
            .ok()
            .and_then(|(_, s)| {
                s.lines().find_map(|line| {
                    line.strip_prefix("Default: ")
                        .map(|d| d.split(',').next().unwrap_or("").to_string())
                })
            }),
        "firewalld" => run_host("firewall-cmd", &["--list-all"])
            .await
            .ok()
            .filter(|r| r.0)
            .and_then(|r| {
                r.1.lines()
                    .find_map(|s| s.trim().strip_prefix("target: ").map(str::to_owned))
            }),
        "iptables" => run_host("iptables", &["-w", "2", "-S", "INPUT"])
            .await
            .ok()
            .and_then(|(_, s)| {
                s.lines()
                    .find_map(|line| line.strip_prefix("-P INPUT ").map(String::from))
            }),
        _ => None,
    };
    result.unwrap_or_default()
}

pub(crate) async fn ssh_allowed(port: u16) -> Result<()> {
    let host = Host::detect().await;
    if !host.enabled {
        return Ok(());
    }
    let service = format!("{port}/tcp");
    let allowed = match host.manager {
        "ufw" => run_host("ufw", &["status"]).await?.1.lines().any(|line| {
            let mut p = line.split_whitespace();
            let start = p.next().unwrap_or_default();
            (start == service || start == port.to_string()) && p.next() == Some("ALLOW")
        }),
        "firewalld" => {
            let zone = backend::default_zone().await?;
            let args = [format!("--zone={zone}"), format!("--query-port={service}")];
            run_host("firewall-cmd", &[&args[0], &args[1]]).await?.0
                && run_host("firewall-cmd", &["--permanent", &args[0], &args[1]])
                    .await?
                    .0
        }
        "iptables" => {
            host.policy_ports().is_ok_and(|ports| ports.contains(&port))
                || run_host("iptables", &["-w", "2", "-S", "INPUT"])
                    .await?
                    .1
                    .lines()
                    .any(|line| {
                        line.contains("-p tcp ")
                            && line.contains(&format!("--dport {port} "))
                            && line.ends_with("-j ACCEPT")
                    })
        }
        _ => false,
    };
    ensure!(
        allowed,
        "allow TCP port {port} in the active firewall before changing SSH"
    );
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Exposure {
    port: u16,
    protocol: String,
    ipv6: bool,
    block: bool,
}

fn marker(protocol: &str, port: u16) -> String {
    format!("armilore-docker-{protocol}-{port}")
}
async fn chain(binary: &str) -> Option<String> {
    let (ok, forward) = run_host(binary, &["-w", "2", "-S", "FORWARD"]).await.ok()?;
    if !ok
        || !forward
            .lines()
            .any(|line| line.trim() == "-A FORWARD -j DOCKER-USER")
    {
        return None;
    }
    run_host(binary, &["-w", "2", "-S", "DOCKER-USER"])
        .await
        .ok()
        .filter(|r| r.0)
        .map(|r| r.1)
}
pub(crate) async fn list() -> Result<Value> {
    let (ps, v4, v6) = tokio::join!(
        run_host("docker", &["ps", "--format", "{{.Names}}\t{{.Ports}}"]),
        chain("iptables"),
        chain("ip6tables")
    );
    let mut ports = BTreeMap::<(bool, String, u16), Vec<String>>::new();
    if let Ok((true, items)) = ps {
        for line in items.lines() {
            let Some((name, bindings)) = line.split_once('\t') else {
                continue;
            };
            for item in bindings.split(',') {
                let Some((address, right)) = item.trim().split_once("->") else {
                    continue;
                };
                let Some((host, range)) = address.rsplit_once(':') else {
                    continue;
                };
                let Some((_, protocol)) = right.rsplit_once('/') else {
                    continue;
                };
                if !matches!(protocol, "tcp" | "udp") {
                    continue;
                }
                let (a, b) = range.split_once('-').unwrap_or((range, range));
                let (Ok(a), Ok(b)) = (a.parse::<u16>(), b.parse::<u16>()) else {
                    continue;
                };
                ensure!(
                    b >= a && (b - a) as usize + ports.len() < 4096,
                    "too many exposed ports"
                );
                for port in a..=b {
                    ports
                        .entry((host.contains(':'), protocol.into(), port))
                        .or_default()
                        .push(format!("{name} · {host}"))
                }
            }
        }
    }
    for (ipv6, chain) in [(false, &v4), (true, &v6)] {
        for field in chain.as_deref().unwrap_or("").split_whitespace() {
            if let Some((proto, port)) = field
                .trim_matches('"')
                .strip_prefix("armilore-docker-")
                .and_then(|s| s.split_once('-'))
                && matches!(proto, "tcp" | "udp")
                && let Ok(port) = port.parse::<u16>()
            {
                ports.entry((ipv6, proto.into(), port)).or_default();
            }
        }
    }
    let items: Vec<_> = ports
        .into_iter()
        .map(|((v, proto, p), names)| {
            let chain = if v {
                &v6
            } else {
                &v4
            };
            let blocked = chain.as_ref().is_some_and(|s| s.split_whitespace().any(|word| word.trim_matches('"') == marker(&proto, p)));
            json!({"port":p,"protocol":proto,"ipv6":v,"names":names,"available":chain.is_some(),"blocked":blocked})
        })
        .collect();
    Ok(json!(items))
}

impl Operator {
    pub(crate) async fn expose(self, req: Exposure) -> Result<()> {
        let Exposure {
            port,
            protocol,
            ipv6,
            block,
        } = req;
        ensure!(
            port > 0 && matches!(protocol.as_str(), "tcp" | "udp"),
            "invalid Docker port"
        );
        let tag = marker(&protocol, port);
        self.apply(
            if block {
                "docker.block"
            } else {
                "docker.remove"
            },
            &tag,
            async {
                let binary = if ipv6 { "ip6tables" } else { "iptables" };
                ensure!(
                    chain(binary).await.is_some(),
                    "DOCKER-USER is not available"
                );
                if block {
                    ensure!(
                        !management::panel_ports(&self.state)?.contains(&port)
                            && !management::ssh_ports().await.contains(&port),
                        "management port is protected"
                    );
                    ensure!(
                        list()
                            .await?
                            .as_array()
                            .is_some_and(|rows| rows.iter().any(|r| r["ipv6"] == ipv6
                                && r["port"] == port
                                && r["protocol"] == protocol
                                && r["blocked"] == false)),
                        "published port changed"
                    );
                }
                checked_host(
                    binary,
                    &[
                        "-w",
                        "2",
                        if block { "-I" } else { "-D" },
                        "DOCKER-USER",
                        "-p",
                        &protocol,
                        "-m",
                        "conntrack",
                        "--ctdir",
                        "ORIGINAL",
                        "--ctstate",
                        "DNAT",
                        "--ctorigdstport",
                        &port.to_string(),
                        "-m",
                        "comment",
                        "--comment",
                        &tag,
                        "-j",
                        "DROP",
                    ],
                )
                .await
            },
        )
        .await
    }
    pub(crate) async fn reload(self) -> Result<()> {
        self.apply("reload", "host", async {
            let host = Host::detect().await;
            ensure!(host.enabled, "firewall is inactive");
            let mut ports = management::panel_ports(&self.state)?;
            ports.extend(management::ssh_ports().await);
            for port in ports {
                ssh_allowed(port).await?
            }
            match host.manager {
                "ufw" => checked_host("ufw", &["reload"]).await,
                "firewalld" => checked_host("firewall-cmd", &["--reload"]).await,
                _ => bail!("this firewall has no reloadable service"),
            }
        })
        .await
    }
}
