//! The browser sends only edits. Never send the original environment or command
//! to the browser, a recovery ticket, or the controller of a remote node.
use super::super::{
    Action,
    container::{valid_env_key, validate_environment},
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

mod limits;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Edits {
    #[serde(default)]
    runtime: bool,
    pub(super) keep_image: bool,
    pub(super) replace_ports: bool,
    pub(super) detach: Vec<String>,
    pub(super) unset: Vec<String>,
}

pub(super) fn env_name(line: &str) -> &str {
    line.split_once('=').map_or(line, |(name, _)| name)
}

pub(super) fn values(item: &Value) -> impl Iterator<Item = &str> {
    item["Env"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

fn has_ports(item: &Value) -> bool {
    !matches!(
        item["HostConfig"]["NetworkMode"].as_str(),
        Some("host" | "none")
    )
}

// Docker can omit memory mounts from the runtime Mounts array. Both --tmpfs
// and --mount type=tmpfs must still reserve their target during edits.
fn current_mounts(item: &Value) -> BTreeMap<&str, Value> {
    let mut mounts = BTreeMap::new();
    let host = &item["HostConfig"];
    for entry in item["Mounts"].as_array().into_iter().flatten() {
        if let Some(target) = entry["Destination"].as_str() {
            mounts.insert(target,json!({
                "type":entry["Type"], "mount":target, "readonly":entry["RW"]==false,
                "source": if entry["Type"]=="volume" { &entry["Name"] } else { &entry["Source"] },
                "declared":!item["Config"]["Volumes"][target].is_null()
            }));
        }
    }
    let mut memory = |target, readonly: bool| {
        mounts.entry(target).or_insert_with(|| {
            json!({
                "type":"tmpfs","mount":target,"readonly":readonly,"source":null,
                "declared":!item["Config"]["Volumes"][target].is_null()
            })
        });
    };
    for (target, options) in host["Tmpfs"].as_object().into_iter().flatten() {
        memory(
            target.as_str(),
            options
                .as_str()
                .unwrap_or_default()
                .split(',')
                .any(|flag| flag == "ro"),
        );
    }
    for entry in host["Mounts"].as_array().into_iter().flatten() {
        if entry["Type"] == "tmpfs"
            && let Some(target) = entry["Target"].as_str()
        {
            memory(target, entry["ReadOnly"] == true);
        }
    }
    mounts
}

pub(super) fn preview(item: &Value, spec: &Value) -> Value {
    let names = values(&item["Config"])
        .map(env_name)
        .filter(|key| valid_env_key(key))
        .collect::<BTreeSet<_>>();
    let mounts = current_mounts(item).into_values().collect::<Vec<_>>();
    let networks = item["NetworkSettings"]["Networks"]
        .as_object()
        .into_iter()
        .flat_map(|n| n.keys())
        .collect::<Vec<_>>();
    json!({
        "env_names":names,"mounts":mounts,"networks":networks,
        "flags":{"read_only":spec["HostConfig"]["ReadonlyRootfs"]==true,
          "tty":spec["Tty"]==true, "open_stdin":spec["OpenStdin"]==true, "init":spec["HostConfig"]["Init"]==true,
          "privileged":spec["HostConfig"]["Privileged"]==true},
        "limits":limits::preview(&spec["HostConfig"]),
        "ports":spec["HostConfig"]["PortBindings"],"can_publish":has_ports(item),
        "publish_all":spec["HostConfig"]["PublishAllPorts"] == true,
        "needs_ports":super::config::needs_ports(spec)
    })
}

impl Edits {
    pub(super) fn validate(&self, req: &Action) -> Result<()> {
        ensure!(
            !self.keep_image
                || self.runtime
                || self.replace_ports
                || limits::changed(req)
                || !self.detach.is_empty()
                || !self.unset.is_empty()
                || !req.mounts.is_empty()
                || req.environment.lines().any(|l| !l.is_empty()),
            "no container changes"
        );
        ensure!(
            !self.keep_image || !req.pull_always,
            "cannot pull while retaining the current image"
        );
        ensure!(
            req.volume.is_empty() && req.mount.is_empty(),
            "use the mount list for container edits"
        );
        ensure!(
            self.replace_ports || (req.ports.is_empty() && !req.publish_all),
            "unexpected port mappings"
        );
        req.append_ports(&mut Vec::new())?;
        req.append_mounts(&mut Vec::new())?;
        limits::validate(req)?;
        if self.runtime {
            req.options.append(&mut Vec::new())?;
            req.endpoint.append(&mut Vec::new(), &req.network, true)?;
            ensure!(
                req.network.is_empty() || super::super::valid_name(&req.network),
                "invalid network"
            );
        }
        validate_environment(&req.environment)?;
        ensure!(
            self.unset.len() <= 512 && self.detach.len() <= 64,
            "too many container edits"
        );
        let mut keys = req
            .environment
            .lines()
            .map(env_name)
            .collect::<BTreeSet<_>>();
        for key in &self.unset {
            ensure!(
                valid_env_key(key) && keys.insert(key.as_str()),
                "conflicting environment changes"
            );
        }
        Ok(())
    }

    pub(super) fn apply(&self, req: &Action, item: &Value, spec: &mut Value) -> Result<()> {
        limits::apply(req, &mut spec["HostConfig"])?;
        if self.runtime {
            req.options.apply_overrides(spec)?;
            if !req.network.is_empty() {
                req.endpoint.apply_overrides(spec, &req.network)?;
            }
        }
        if self.replace_ports {
            ensure!(
                has_ports(item),
                "the container network cannot publish ports"
            );
            // Drop ports inherited from earlier -p options. Docker merges in the new image defaults.
            spec["ExposedPorts"] = json!({});
            spec["HostConfig"]["PortBindings"] = json!({});
            spec["HostConfig"]["PublishAllPorts"] = json!(req.publish_all);
            for mapping in &req.ports {
                mapping.add_to_engine(spec);
            }
        }
        if !req.environment.is_empty() || !self.unset.is_empty() {
            let updates = req
                .environment
                .lines()
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>();
            let mut names = updates
                .iter()
                .map(|line| env_name(line))
                .collect::<BTreeSet<_>>();
            let mut env = values(&item["Config"]).collect::<Vec<_>>();
            for key in &self.unset {
                ensure!(
                    env.iter().any(|v| env_name(v) == key),
                    "environment variable no longer exists"
                );
                names.insert(key.as_str());
            }
            env.retain(|line| !names.contains(env_name(line)));
            env.extend(updates);
            // Docker uses a bare key to suppress a value supplied by the image.
            env.extend(self.unset.iter().map(String::as_str));
            spec["Env"] = json!(env);
        }
        if !req.mounts.is_empty() || !self.detach.is_empty() {
            self.apply_mounts(req, item, &mut spec["HostConfig"])?;
        }
        Ok(())
    }

    fn apply_mounts(&self, req: &Action, item: &Value, host: &mut Value) -> Result<()> {
        let mut occupied = current_mounts(item);
        for path in &self.detach {
            ensure!(
                occupied.remove(path.as_str()).is_some(),
                "unknown or duplicate mount"
            );
            let before = occupied_mounts(host);
            if let Some(mounts) = host["Mounts"].as_array_mut() {
                mounts.retain(|m| m["Target"] != path.as_str());
            }
            if let Some(binds) = host["Binds"].as_array_mut() {
                binds.retain(|v| v.as_str().is_none_or(|s| bind_target(s) != path));
            }
            if let Some(tmpfs) = host["Tmpfs"].as_object_mut() {
                tmpfs.remove(path);
            }
            ensure!(
                occupied_mounts(host) + 1 == before,
                "cannot safely detach this mount"
            );
        }
        if host["Mounts"].is_null() {
            host["Mounts"] = json!([]);
        }
        let mounts = host["Mounts"]
            .as_array_mut()
            .context("invalid mount list")?;
        for mount in &req.mounts {
            let entry = mount.engine_spec()?;
            let target = entry["Target"].as_str().context("missing mount path")?;
            ensure!(
                !occupied.contains_key(target),
                "detach the previous mount at {target} first"
            );
            mounts.push(entry);
        }
        // A declared VOLUME would otherwise turn into a new, empty anonymous volume.
        for path in &self.detach {
            ensure!(
                item["Config"]["Volumes"][path].is_null()
                    || mounts.iter().any(|m| m["Target"] == path.as_str()),
                "the image declares {path} as a volume; select a replacement at this destination"
            );
        }
        Ok(())
    }
}

fn occupied_mounts(host: &Value) -> usize {
    host["Mounts"].as_array().map_or(0, Vec::len)
        + host["Binds"].as_array().map_or(0, Vec::len)
        + host["Tmpfs"].as_object().map_or(0, serde_json::Map::len)
}

pub(super) fn bind_target(spec: &str) -> &str {
    let mut parts = spec.split(':');
    let source = parts.next().unwrap_or_default();
    parts
        .next()
        .filter(|s| s.starts_with('/'))
        .unwrap_or(source)
}
