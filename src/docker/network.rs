//! Docker network addressing and per-container endpoints.
use super::{append_pairs, valid_name};
use crate::ops::ip::IpRange;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct NetworkOptions {
    driver: String,
    parent: String,
    internal: bool,
    ipv6: bool,
    subnet: String,
    gateway: String,
    range: String,
    subnet6: String,
    gateway6: String,
    range6: String,
    reserved: Vec<String>,
    labels: Vec<String>,
    options: Vec<String>,
}

fn subnet_range(cidr: &str, v6: bool) -> Result<IpRange> {
    let range = cidr.parse::<IpRange>()?;
    ensure!(
        range.prefix.is_some() && range.address.is_ipv6() == v6,
        "invalid Docker subnet or IP range"
    );
    ensure!(
        !cidr.chars().any(char::is_whitespace) && range.network() == range.address,
        "use a network address without host bits in {cidr}"
    );
    Ok(range)
}

impl NetworkOptions {
    pub(super) fn create(&self, name: &str) -> Result<Vec<String>> {
        let driver = match self.driver.as_str() {
            "" => "bridge",
            d @ ("bridge" | "overlay" | "macvlan" | "ipvlan") => d,
            _ => anyhow::bail!("unsupported network driver"),
        };
        let mut args = vec![
            "network".into(),
            "create".into(),
            "--driver".into(),
            driver.into(),
        ];
        if matches!(driver, "macvlan" | "ipvlan") {
            ensure!(
                valid_name(&self.parent) && self.parent.len() <= 15,
                "invalid parent interface"
            );
            args.extend(["--opt".into(), format!("parent={}", self.parent)]);
        }
        if driver == "overlay" {
            args.push("--attachable".into());
        }
        if self.internal {
            args.push("--internal".into());
        }
        if self.ipv6 {
            args.push("--ipv6".into());
        }
        let mut occupied = HashSet::new();
        let mut subnets = Vec::new();
        for (cidr, gateway, range, v6) in [
            (&self.subnet, &self.gateway, &self.range, false),
            (&self.subnet6, &self.gateway6, &self.range6, true),
        ] {
            if cidr.is_empty() && gateway.is_empty() && range.is_empty() {
                continue;
            }
            ensure!(!v6 || self.ipv6, "enable IPv6 for IPv6 addressing");
            let subnet = subnet_range(cidr, v6)?;
            args.extend(["--subnet".into(), cidr.clone()]);
            if !gateway.is_empty() {
                let ip = gateway.parse::<IpAddr>()?;
                ensure!(subnet.contains(ip), "gateway outside {cidr}");
                occupied.insert(ip);
                args.extend(["--gateway".into(), ip.to_string()]);
            }
            if !range.is_empty() {
                let pool = subnet_range(range, v6)?;
                ensure!(
                    pool.prefix >= subnet.prefix && subnet.contains(pool.address),
                    "IP allocation range outside {cidr}"
                );
                args.extend(["--ip-range".into(), range.clone()]);
            }
            subnets.push(subnet);
        }
        append_pairs(&mut args, "--aux-address", &self.reserved)?;
        for entry in &self.reserved {
            let (_, value) = entry.split_once('=').context("expected name=ip")?;
            let ip = value.parse::<IpAddr>()?;
            ensure!(
                subnets.iter().any(|s| s.contains(ip)) && occupied.insert(ip),
                "reserved address outside subnet, duplicated or assigned to gateway"
            );
        }
        append_pairs(&mut args, "--label", &self.labels)?;
        append_pairs(&mut args, "--opt", &self.options)?;
        args.push(name.to_owned());
        Ok(args)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Endpoint {
    ip: Option<Ipv4Addr>,
    ip6: Option<Ipv6Addr>,
    aliases: Vec<String>,
}

impl Endpoint {
    pub(super) fn append(&self, args: &mut Vec<String>, network: &str, create: bool) -> Result<()> {
        if self.ip.is_none() && self.ip6.is_none() && self.aliases.is_empty() {
            return Ok(());
        }
        ensure!(
            !matches!(network, "" | "none" | "host" | "bridge"),
            "select a user-defined network"
        );
        if let Some(ip) = self.ip {
            args.extend(["--ip".into(), ip.to_string()]);
        }
        if let Some(ip) = self.ip6 {
            args.extend(["--ip6".into(), ip.to_string()]);
        }
        let flag = if create { "--network-alias" } else { "--alias" };
        ensure!(self.aliases.len() <= 32, "too many network aliases");
        let mut seen = HashSet::new();
        for alias in &self.aliases {
            ensure!(
                valid_name(alias) && seen.insert(alias),
                "invalid or duplicate network alias"
            );
            args.extend([flag.into(), alias.clone()]);
        }
        Ok(())
    }
}
