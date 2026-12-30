//! Turn inspect data into a create request. Keep secrets on the selected node.
use super::super::{hex_id, valid_name};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

pub(super) const OWNER: &str = "io.armilore.replacement";

pub(super) fn name(item: &Value) -> Result<&str> {
    item["Name"]
        .as_str()
        .and_then(|s| s.strip_prefix('/'))
        .filter(|s| valid_name(s))
        .context("invalid Docker container name")
}

pub(super) fn revision(item: &Value) -> Result<String> {
    let host = &item["HostConfig"];
    let config = &item["Config"];
    ensure!(
        item["Id"].as_str().is_some_and(hex_id) && host.is_object() && config.is_object(),
        "incomplete container configuration"
    );
    ensure!(
        matches!(
            item["State"]["Status"].as_str(),
            Some("running" | "exited" | "created")
        ),
        "stop or resume this container before replacing its image"
    );
    ensure!(
        host["AutoRemove"] != true,
        "auto-remove containers cannot be rolled back"
    );
    ensure!(
        config["StopTimeout"]
            .as_i64()
            .is_none_or(|s| (0..=i64::from(crate::docker::MAX_STOP_SECONDS)).contains(&s)),
        "unsupported container stop timeout"
    );
    ensure!(
        config["Labels"].as_object().is_none_or(|labels| !labels
            .keys()
            .any(|k| k.starts_with("com.docker.compose.")
                || k.starts_with("com.docker.swarm.")
                || k.starts_with("io.kubernetes."))),
        "update this service through its orchestrator"
    );
    ensure!(
        !host["NetworkMode"]
            .as_str()
            .unwrap_or_default()
            .starts_with("container:")
            && host["VolumesFrom"].as_array().is_none_or(Vec::is_empty)
            && host["Links"].as_array().is_none_or(Vec::is_empty),
        "container shares a namespace, volumes or legacy links"
    );
    // Daemon map iteration can change mount order between two inspect requests.
    let mut mounts: Vec<_> = item["Mounts"].as_array().into_iter().flatten().collect();
    mounts.sort_by(|a, b| a["Destination"].as_str().cmp(&b["Destination"].as_str()));
    Ok(crate::auth::sha256_hex(serde_json::to_vec(&json!([
        item["Id"],
        name(item)?,
        item["Image"],
        item["State"]["Status"],
        item["State"]["StartedAt"],
        host,
        config,
        mounts,
        item["NetworkSettings"]["Ports"],
        item["NetworkSettings"]["Networks"]
    ]))?))
}

pub(super) fn preview(item: &Value) -> Result<Value> {
    let revision = revision(item)?;
    let config = &item["Config"];
    let host = &item["HostConfig"];
    let spec = prepare(item, "", "")?;
    let edits = super::edits::preview(item, &spec);
    Ok(json!({
        "edits":edits,
        "name":name(item)?, "revision":revision, "running":item["State"]["Running"],
        "image":config["Image"], "image_id":item["Image"], "restart":host["RestartPolicy"]["Name"],
        "ports":spec["HostConfig"]["PortBindings"].as_object().map_or(0, |m| m.values().filter_map(Value::as_array).map(Vec::len).sum::<usize>()),
        "mounts":edits["mounts"].as_array().map_or(0,Vec::len),
        "env":config["Env"].as_array().map_or(0,Vec::len),
        "networks":item["NetworkSettings"]["Networks"].as_object().map_or(0,serde_json::Map::len)
    }))
}

pub(super) fn prepare(item: &Value, image: &str, token: &str) -> Result<Value> {
    let mut spec = item["Config"].clone();
    let mut host = item["HostConfig"].clone();
    spec["Image"] = json!(image);
    let short_id = item["Id"].as_str().and_then(|id| id.get(..12));
    if short_id.is_some() && spec["Hostname"].as_str() == short_id {
        spec["Hostname"] = json!("");
    }
    spec["Labels"][OWNER] = json!(token);
    preserve_volumes(&mut host, item)?;
    // Docker normally allocates a fresh host port for a blank HostPort or -P.
    // Pin the actual bindings when available so clients can retain their endpoint.
    if let Some(ports) = item["NetworkSettings"]["Ports"].as_object() {
        for (port, bindings) in ports {
            if bindings.as_array().is_some_and(|v| !v.is_empty()) {
                host["PortBindings"][port] = bindings.clone();
            }
        }
    }
    if host["PublishAllPorts"] == true && item["State"]["Running"] == true {
        host["PublishAllPorts"] = json!(false);
    }

    let mut endpoints = json!({});
    for (network, current) in item["NetworkSettings"]["Networks"]
        .as_object()
        .into_iter()
        .flatten()
    {
        let mut endpoint = json!({});
        // Assigned addresses, sandbox IDs, generated DNS names and endpoint IDs
        // belong to the old sandbox. IPAMConfig contains explicitly requested IPs.
        for key in ["IPAMConfig", "Aliases", "DriverOpts", "GwPriority"] {
            if !current[key].is_null() {
                endpoint[key] = current[key].clone();
            }
        }
        if let Some(aliases) = endpoint["Aliases"].as_array_mut() {
            aliases.retain(|alias| alias.as_str() != short_id && alias != &item["Id"]);
        }
        endpoints[network] = endpoint;
    }
    spec["NetworkingConfig"] = json!({"EndpointsConfig":endpoints});
    host["RestartPolicy"] = json!({"Name":"no","MaximumRetryCount":0});
    spec["HostConfig"] = host;
    Ok(spec)
}

// Stopped containers may have lost the daemon's random port assignment. Require
// an explicit decision before allowing another assignment.
pub(super) fn needs_ports(spec: &Value) -> bool {
    let host = &spec["HostConfig"];
    host["PublishAllPorts"] == true
        || host["PortBindings"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.values())
            .any(|bindings| {
                bindings.as_array().is_none_or(|list| {
                    list.is_empty()
                        || list.iter().any(|b| {
                            b["HostPort"]
                                .as_str()
                                .is_none_or(|port| matches!(port, "" | "0"))
                        })
                })
            })
}

fn preserve_volumes(host: &mut Value, item: &Value) -> Result<()> {
    // An image VOLUME and a --mount without source are both anonymous. Always
    // reconnect their resolved volume instead of silently creating an empty one.
    for mount in item["Mounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["Type"] == "volume")
    {
        let dst = mount["Destination"]
            .as_str()
            .context("volume destination unavailable")?;
        let src = mount["Name"]
            .as_str()
            .filter(|s| valid_name(s))
            .context("volume identity unavailable")?;
        if let Some(entry) = host["Mounts"]
            .as_array_mut()
            .and_then(|list| list.iter_mut().find(|m| m["Target"] == dst))
        {
            ensure!(entry["Type"] == "volume", "volume type changed");
            entry["Source"] = json!(src);
            // Reconnecting an empty volume must not seed it with data from the new image.
            entry["VolumeOptions"]["NoCopy"] = json!(true);
            continue;
        }
        if let Some(binds) = host["Binds"].as_array_mut() {
            if let Some(bind) = binds.iter_mut().find(|b| {
                b.as_str().is_some_and(|s| {
                    let mut parts = s.split(':');
                    parts.next() == Some(src) && parts.next() == Some(dst)
                })
            }) {
                let value = bind.as_str().context("invalid volume binding")?;
                let options = value.split(':').nth(2);
                if !options.is_some_and(|flags| flags.split(',').any(|flag| flag == "nocopy")) {
                    let separator = if options.is_some() { "," } else { ":" };
                    *bind = json!(format!("{value}{separator}nocopy"));
                }
                continue;
            }
            binds.retain(|b| {
                b.as_str()
                    .is_none_or(|s| super::edits::bind_target(s) != dst)
            });
        }
        if host["Mounts"].is_null() {
            host["Mounts"] = json!([]);
        }
        host["Mounts"]
            .as_array_mut()
            .context("invalid mount configuration")?
            .push(json!({
                "Type":"volume","Source":src,"Target":dst,"ReadOnly":mount["RW"]==false,
                "VolumeOptions":{"NoCopy":true}
            }));
    }
    Ok(())
}
