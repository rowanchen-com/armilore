use super::StreamUpstream;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt::Write as _;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct HttpUpstream {
    pub name: String,
    algorithm: String,
    nodes: Vec<StreamUpstream>,
}

impl HttpUpstream {
    pub(super) fn validate_all(groups: &mut [Self]) -> Result<()> {
        ensure!(groups.len() <= 16, "too many upstream groups");
        let mut names = BTreeSet::new();
        for group in groups {
            ensure!(
                (1..=48).contains(&group.name.len())
                    && group.name.bytes().all(|b| b.is_ascii_lowercase()
                        || b.is_ascii_digit()
                        || b"_-".contains(&b))
                    && names.insert(group.name.clone()),
                "invalid or repeated upstream name"
            );
            ensure!(
                matches!(
                    group.algorithm.as_str(),
                    "round_robin" | "weighted" | "least_conn" | "ip_hash"
                ),
                "unknown upstream algorithm"
            );
            ensure!(
                (1..=64).contains(&group.nodes.len())
                    && group.nodes.iter().any(|n| n.strategy == "primary"),
                "select at least one primary upstream node"
            );
            let mut addresses = BTreeSet::new();
            for node in &mut group.nodes {
                *node = std::mem::take(node).validate()?;
                ensure!(
                    addresses.insert(node.server.to_lowercase()),
                    "duplicate upstream node"
                );
                ensure!(
                    node.strategy != "backup" || group.algorithm != "ip_hash",
                    "IP hash cannot use backup nodes"
                );
                if group.algorithm == "round_robin" {
                    node.weight = 1;
                }
            }
        }
        Ok(())
    }

    pub(super) fn render(&self, out: &mut String, id: i64) {
        writeln!(out, "upstream armilore_http_{id}_{} {{", self.name).unwrap();
        if matches!(self.algorithm.as_str(), "ip_hash" | "least_conn") {
            writeln!(out, "    {};", self.algorithm).unwrap();
        }
        for node in &self.nodes {
            let strategy = match node.strategy.as_str() {
                "down" => " down",
                "backup" => " backup",
                _ => "",
            };
            writeln!(
                out,
                "    server {} weight={} max_fails={} fail_timeout={}{} max_conns={}{strategy};",
                node.server,
                node.weight,
                node.max_fails,
                node.fail_timeout,
                node.fail_timeout_unit,
                node.max_conns
            )
            .unwrap();
        }
        writeln!(out, "}}").unwrap();
    }
}
