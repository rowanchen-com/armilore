//! On raw iptables hosts append a reversible default filter after existing INPUT
//! rules. No change to the chain policy, forwarding, Docker NAT or other owners.
use super::{Host, backend::Step, run_cmd};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub(super) struct Policy {
    v4: bool,
    v6: bool,
    tcp: Vec<u16>,
}

impl Policy {
    pub async fn prepare(state: &AppState, host: &Host) -> Result<Self> {
        let tcp = if host.switch_enabled() {
            host.policy_ports()?
        } else {
            let panel = state
                .config
                .read()
                .ok()
                .context("missing panel configuration")?
                .listen
                .parse::<std::net::SocketAddr>()?
                .port();
            let mut ports = vec![22, 80, 443, panel];
            if let Ok((true, config)) = run_cmd("sshd", &["-T".into()]).await {
                ports.extend(
                    config
                        .lines()
                        .filter_map(|l| l.strip_prefix("port ")?.parse::<u16>().ok()),
                );
            }
            // Include socket-activated sshd and live listeners using a nonstandard config.
            if let Ok((true, sockets)) = run_cmd("ss", &["-Hlnpt".into()]).await {
                for line in sockets
                    .lines()
                    .filter(|l| l.contains("\"sshd\"") || l.contains("\"dropbear\""))
                {
                    if let Some(port) = line
                        .split_whitespace()
                        .nth(3)
                        .and_then(|s| s.rsplit_once(':'))
                        .and_then(|(_, p)| p.parse::<u16>().ok())
                    {
                        ports.push(port);
                    }
                }
            }
            ports.sort_unstable();
            ports.dedup();
            ports
        };
        ensure!(
            !tcp.is_empty() && tcp.len() <= 15,
            "invalid number of protected TCP ports"
        );
        let plan = Self {
            v4: host.v4,
            v6: host.v6,
            tcp,
        };
        plan.verify(host.switch_enabled()).await?;
        Ok(plan)
    }

    fn steps(&self) -> Vec<Step> {
        let tcp = self
            .tcp
            .iter()
            .map(u16::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let mut steps = Vec::new();
        for (tool, available, udp) in [
            ("iptables", self.v4, "67,68,443"),
            ("ip6tables", self.v6, "443,546,547"),
        ] {
            if !available {
                continue;
            }
            for (proto, ports) in [("tcp", tcp.as_str()), ("udp", udp)] {
                let args = |verb: &str| {
                    let marker = format!("armilore-policy-{proto}");
                    [
                        "-w",
                        "2",
                        verb,
                        "INPUT",
                        "!",
                        "-i",
                        "lo",
                        "-p",
                        proto,
                        "-m",
                        "multiport",
                        "!",
                        "--dports",
                        ports,
                        "-m",
                        "conntrack",
                        "--ctstate",
                        "NEW",
                        "-m",
                        "comment",
                        "--comment",
                        &marker,
                        "-j",
                        "DROP",
                    ]
                    .into_iter()
                    .map(String::from)
                    .collect()
                };
                steps.push(Step {
                    tool,
                    add: args("-A"),
                    remove: args("-D"),
                    check: args("-C"),
                });
            }
        }
        steps
    }

    pub async fn verify(&self, enabled: bool) -> Result<()> {
        for rule in self.steps() {
            ensure!(
                rule.exists().await? == enabled,
                "Armilore input policy is incomplete or has changed"
            );
        }
        Ok(())
    }

    // Reconcile each family separately so a partially applied switch can always be retried.
    pub async fn apply(&self, enabled: bool) -> Result<()> {
        for rule in self.steps() {
            if rule.exists().await? != enabled {
                rule.change(!enabled).await?;
            }
        }
        self.verify(enabled).await
    }
}
