//! Docker network addressing and per-container endpoints.
use super::{append_pairs, engine::Engine, rows, run, valid_name};
use crate::ops::ip::IpRange;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

pub(super) const PANEL_NETWORK: &str = "armilore-network";
const OWNER: &str = "com.armilore.network";

/// Only provision the panel bridge on the selected host's local engine. Reading
/// inventory must never change networking or take ownership of an existing name.
pub(crate) async fn prepare_bridge() {
    let Ok(engine) = Engine::connect().await else {
        return;
    };
    if let Err(error) = ensure_bridge(&engine).await {
        tracing::warn!("could not prepare {PANEL_NETWORK}: {error:#}");
    }
}

async fn ensure_bridge(engine: &Engine) -> Result<()> {
    let existing = engine.networks().await?;
    if existing.iter().any(|net| net["Name"] == PANEL_NETWORK) {
        return Ok(());
    }
    engine
        .create_bridge(PANEL_NETWORK, json!({(OWNER):"default"}))
        .await
}

pub(super) fn reserved(name: &str) -> bool {
    matches!(name, "bridge" | "none" | "host" | PANEL_NETWORK)
}

pub(super) async fn check_remove(target: &str) -> Result<()> {
    // A short ID and a full ID can refer to a protected network too.
    let name = run(
        &["network", "inspect", "--format", "{{.Name}}", target],
        8,
        512,
    )
    .await?;
    ensure!(
        !name.is_empty() && !reserved(&name),
        "reserved Docker network"
    );
    Ok(())
}

fn summary(net: &Value) -> Value {
    let pools = net["IPAM"]["Config"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["Subnet"].as_str().is_some_and(|s| !s.is_empty()))
        .map(|p| json!({"Subnet":p["Subnet"],"Gateway":p["Gateway"],"IPRange":p["IPRange"]}))
        .collect::<Vec<_>>();
    json!({
        "ID":net["Id"], "Name":net["Name"], "Driver":net["Driver"],
        "Scope":net["Scope"], "CreatedAt":net["Created"], "IPAM":pools,
        "Internal":net["Internal"] == true,
        "Reserved":net["Name"].as_str().is_some_and(reserved),
        "PanelNetwork":net["Name"] == PANEL_NETWORK && net["Driver"] == "bridge"
            && net["Labels"][OWNER] == "default" && net["Internal"] != true,
    })
}

pub(super) async fn list() -> Result<Vec<Value>> {
    // The Engine list includes IPAM for all networks in one response.
    if let Ok(Ok(nets)) = tokio::time::timeout(std::time::Duration::from_secs(6), async {
        Engine::connect().await?.networks().await
    })
    .await
    {
        return Ok(nets.iter().map(summary).collect());
    }
    // Non-Unix contexts use the CLI. Inspect IDs in batches, never one client per row.
    let output = run(&["network", "ls", "--no-trunc", "--quiet"], 8, 1024 * 1024).await?;
    let ids = output.lines().collect::<Vec<_>>();
    ensure!(
        ids.iter().all(|id| valid_name(id)),
        "invalid Docker network ID"
    );
    let mut items = Vec::with_capacity(ids.len());
    let format = concat!(
        r#"{"Id":{{json .Id}},"Name":{{json .Name}},"Driver":{{json .Driver}},"#,
        r#""Scope":{{json .Scope}},"Created":{{json .Created}},"Internal":{{.Internal}},"#,
        r#""IPAM":{{json .IPAM}},"Labels":{{json .Labels}}}"#
    );
    for batch in ids.chunks(128) {
        let mut args = vec!["network", "inspect", "--format", format];
        args.extend_from_slice(batch);
        let data = run(&args, 8, 4 * 1024 * 1024).await?;
        items.extend(rows(&data)?.iter().map(summary));
    }
    Ok(items)
}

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
    pub(super) fn apply_overrides(
        &self,
        spec: &mut serde_json::Value,
        network: &str,
    ) -> Result<()> {
        let endpoint = &mut spec["NetworkingConfig"]["EndpointsConfig"][network];
        ensure!(
            endpoint.is_object() && !matches!(network, "host" | "none" | "bridge"),
            "select an existing custom network"
        );
        if let Some(ip) = self.ip {
            endpoint["IPAMConfig"]["IPv4Address"] = serde_json::json!(ip);
        }
        if let Some(ip) = self.ip6 {
            endpoint["IPAMConfig"]["IPv6Address"] = serde_json::json!(ip);
        }
        if !self.aliases.is_empty() {
            endpoint["Aliases"] = serde_json::json!(self.aliases);
        }
        Ok(())
    }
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
