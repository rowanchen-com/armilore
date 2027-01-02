//! Compare Docker's effective result with the requested state before cutover.
//! Report names of settings, never their environment values or start commands.
use super::edits::{bind_target, env_name, values};
use anyhow::{Context, Result, ensure};
use serde_json::Value;

pub(super) fn created(old: &Value, spec: &Value, new: &Value) -> Result<()> {
    let env = &new["Config"];
    for variable in values(spec) {
        if variable.contains('=') {
            ensure!(
                values(env).any(|v| v == variable),
                "environment variable changed during creation"
            );
        } else {
            ensure!(
                !values(env).any(|v| v.contains('=') && env_name(v) == variable),
                "removed environment variable was restored"
            );
        }
    }
    let host = &spec["HostConfig"];
    for key in [
        "Memory",
        "MemoryReservation",
        "MemorySwap",
        "NanoCpus",
        "CpuShares",
        "CpuQuota",
        "CpuPeriod",
        "CpusetCpus",
        "PidsLimit",
        "ReadonlyRootfs",
        "Privileged",
    ] {
        ensure!(
            new["HostConfig"][key] == host[key],
            "Docker did not preserve {key}"
        );
    }
    ensure!(
        host["PublishAllPorts"].as_bool().unwrap_or_default()
            == new["HostConfig"]["PublishAllPorts"]
                .as_bool()
                .unwrap_or_default(),
        "Docker changed the port publishing mode"
    );
    mounts(old, host, new)?;
    bindings(host, &new["HostConfig"]["PortBindings"], false)
}

fn at<'a>(entries: &'a Value, key: &str, dst: &str) -> Option<&'a Value> {
    entries.as_array()?.iter().find(|m| m[key] == dst)
}

fn mounts(old: &Value, host: &Value, new: &Value) -> Result<()> {
    for (target, options) in host["Tmpfs"].as_object().into_iter().flatten() {
        ensure!(
            new["HostConfig"]["Tmpfs"][target] == *options,
            "tmpfs options changed for {target}"
        );
    }
    // Engine mount objects carry a destination and the resolved volume name.
    for entry in host["Mounts"].as_array().into_iter().flatten() {
        let dst = entry["Target"].as_str().context("missing mount target")?;
        let actual = at(&new["HostConfig"]["Mounts"], "Target", dst)
            .context("requested mount is missing")?;
        ensure!(
            entry["Type"] == actual["Type"]
                && entry["ReadOnly"].as_bool().unwrap_or_default()
                    == actual["ReadOnly"].as_bool().unwrap_or_default(),
            "mount mode changed for {dst}"
        );
        if entry["Type"] == "tmpfs" {
            for key in ["SizeBytes", "Mode"] {
                if !entry["TmpfsOptions"][key].is_null() {
                    ensure!(
                        entry["TmpfsOptions"][key] == actual["TmpfsOptions"][key],
                        "tmpfs options changed for {dst}"
                    );
                }
            }
        } else if matches!(entry["Type"].as_str(), Some("bind" | "volume")) {
            let field = if entry["Type"] == "volume" {
                for option in ["NoCopy", "Subpath"] {
                    let requested = &entry["VolumeOptions"][option];
                    ensure!(
                        requested.is_null() || requested == &actual["VolumeOptions"][option],
                        "volume option {option} changed for {dst}"
                    );
                }
                "Name"
            } else {
                "Source"
            };
            let effective =
                at(&new["Mounts"], "Destination", dst).context("effective mount missing")?;
            ensure!(
                effective["Type"] == entry["Type"]
                    && effective[field] == entry["Source"]
                    && effective["RW"] == (entry["ReadOnly"] != true),
                "mount source or access changed for {dst}"
            );
        }
    }

    for mount in old["Mounts"].as_array().into_iter().flatten() {
        let dst = mount["Destination"]
            .as_str()
            .context("missing original mount destination")?;
        if at(&host["Mounts"], "Target", dst).is_some() {
            continue;
        }
        let bind = host["Binds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .find(|s| bind_target(s) == dst);
        if let Some(binding) = bind {
            let current =
                at(&new["Mounts"], "Destination", dst).context("original mount is missing")?;
            ensure!(
                if mount["Type"] == "volume" {
                    // The approved -v binding can switch the named volume.
                    let (expected, _) = binding
                        .split_once(':')
                        .context("invalid named volume binding")?;
                    current["Type"] == "volume"
                        && current["Name"] == expected
                        && current["RW"] == mount["RW"]
                        && (mount["Name"] != expected || current["Source"] == mount["Source"])
                } else {
                    ["Type", "Source", "Name", "RW"]
                        .into_iter()
                        .all(|k| current[k] == mount[k])
                },
                "original mount changed for {dst}"
            );
        } else if host["Tmpfs"][dst].is_null() {
            ensure!(
                at(&new["Mounts"], "Destination", dst).is_none(),
                "the image recreated a detached mount at {dst}"
            );
        }
    }
    Ok(())
}

fn matches_binding(request: &Value, effective: &Value, running: bool) -> bool {
    let ip = request["HostIp"].as_str().unwrap_or_default();
    let assigned_ip = effective["HostIp"].as_str().unwrap_or_default();
    // Only Docker's unspecified default may expand into IPv4 and IPv6 listeners.
    if ip != assigned_ip && (!running || !ip.is_empty()) {
        return false;
    }
    let number = request["HostPort"].as_str().unwrap_or_default();
    let assigned = effective["HostPort"].as_str().unwrap_or_default();
    match number {
        "" | "0" if running => assigned.parse::<u16>().is_ok_and(|port| port > 0),
        "" | "0" => matches!(assigned, "" | "0"),
        _ => number == assigned,
    }
}

fn bindings(host: &Value, actual: &Value, running: bool) -> Result<()> {
    let expected = &host["PortBindings"];
    for (port, requested) in expected.as_object().into_iter().flatten() {
        for binding in requested.as_array().into_iter().flatten() {
            ensure!(
                actual[port]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|b| matches_binding(binding, b, running)),
                "replacement lost a port binding for {port}"
            );
        }
    }
    if host["PublishAllPorts"] != true {
        // A second public binding for a port intended for loopback is also a mismatch.
        for (port, entries) in actual.as_object().into_iter().flatten() {
            let requested = expected[port]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let active = entries.as_array().map(Vec::as_slice).unwrap_or_default();
            let extra = if running {
                requested
                    .iter()
                    .filter(|b| b["HostIp"].as_str().unwrap_or_default().is_empty())
                    .count()
            } else {
                0
            };
            ensure!(
                active.len() <= requested.len() + extra
                    && active
                        .iter()
                        .all(|b| requested.iter().any(|r| matches_binding(r, b, running))),
                "unexpected address or port published for {port}"
            );
        }
    }
    Ok(())
}

pub(super) fn running(spec: &Value, new: &Value) -> Result<()> {
    let after = &new["NetworkSettings"];
    for (network, previous) in spec["NetworkingConfig"]["EndpointsConfig"]
        .as_object()
        .into_iter()
        .flatten()
    {
        let current = &after["Networks"][network];
        ensure!(
            current.is_object() && previous["IPAMConfig"] == current["IPAMConfig"],
            "replacement lost a network or a configured IP"
        );
    }
    if spec["HostConfig"]["PublishAllPorts"] == true {
        for port in new["Config"]["ExposedPorts"]
            .as_object()
            .into_iter()
            .flat_map(|ports| ports.keys())
        {
            ensure!(
                after["Ports"][port]
                    .as_array()
                    .is_some_and(|entries| !entries.is_empty()),
                "Docker did not publish {port}"
            );
        }
    }
    bindings(&spec["HostConfig"], &after["Ports"], true)
}
