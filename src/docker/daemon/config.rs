//! The editor owns only these fields. Preserve all other daemon and log options.
use super::socket;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DaemonConfig {
    pub registry_mirrors: Vec<String>,
    pub insecure_registries: Vec<String>,
    pub live_restore: bool,
    pub ipv6: bool,
    pub fixed_cidr_v6: String,
    pub ip6tables: bool,
    pub iptables: bool,
    pub debug: bool,
    pub nvidia: bool,
    pub cgroup_driver: String,
    pub socket: String,
    pub log_driver: String,
    pub log_max_size: String,
    pub log_max_file: String,
    pub data_root: String,
}

pub(super) type Document = Map<String, Value>;
pub(super) fn document(raw: &str) -> Result<Document> {
    if raw.trim().is_empty() {
        return Ok(Map::new());
    }
    let Value::Object(obj) = serde_json::from_str(raw).context("cannot parse daemon.json")? else {
        anyhow::bail!("daemon.json must be a JSON object");
    };
    Ok(obj)
}

fn string(obj: &Document, key: &str, default: &str) -> Result<String> {
    match obj.get(key) {
        Some(v) => Ok(v
            .as_str()
            .with_context(|| format!("expected a string for {key}"))?
            .into()),
        None => Ok(default.into()),
    }
}

pub(super) fn list(obj: &Document, key: &str) -> Result<Vec<String>> {
    match obj.get(key) {
        Some(value) => serde_json::from_value(value.clone())
            .map_err(|_| anyhow::anyhow!("expected a string list for {key}")),
        None => Ok(vec![]),
    }
}

fn cgroup_option(value: &str) -> Option<&str> {
    let (key, driver) = value.split_once('=')?;
    key.trim()
        .eq_ignore_ascii_case("native.cgroupdriver")
        .then_some(driver.trim())
}

pub(super) fn read(obj: &Document) -> Result<DaemonConfig> {
    let flag = |key: &str, default: bool| -> Result<bool> {
        match obj.get(key) {
            Some(v) => v
                .as_bool()
                .with_context(|| format!("expected boolean {key}")),
            None => Ok(default),
        }
    };
    let empty = Document::new();
    let options = match obj.get("log-opts") {
        Some(value) => value.as_object().context("expected a log-opts object")?,
        None => &empty,
    };
    Ok(DaemonConfig {
        registry_mirrors: list(obj, "registry-mirrors")?,
        insecure_registries: list(obj, "insecure-registries")?,
        live_restore: flag("live-restore", false)?,
        ipv6: flag("ipv6", false)?,
        fixed_cidr_v6: string(obj, "fixed-cidr-v6", "")?,
        ip6tables: flag("ip6tables", true)?,
        iptables: flag("iptables", true)?,
        debug: flag("debug", false)?,
        nvidia: obj.get("runtimes").and_then(|v| v.get("nvidia")).is_some(),
        cgroup_driver: list(obj, "exec-opts")?
            .iter()
            .rev()
            .find_map(|s| cgroup_option(s))
            .unwrap_or_default()
            .into(),
        socket: socket::selected(&list(obj, "hosts")?),
        log_driver: string(obj, "log-driver", "json-file")?,
        log_max_size: string(options, "max-size", "")?,
        log_max_file: string(options, "max-file", "")?,
        data_root: string(obj, "data-root", "")?,
    })
}

fn merge_list(
    obj: &mut Document,
    key: &str,
    values: &[String],
    valid: impl Fn(&str) -> bool,
) -> Result<()> {
    ensure!(values.len() <= 16, "too many {key} entries");
    let mut items = vec![];
    for item in values {
        let s = item.trim();
        if s.is_empty() {
            continue;
        }
        ensure!(
            s.len() <= 256 && !s.chars().any(|c| c.is_whitespace() || c.is_control()) && valid(s),
            "invalid {key} entry"
        );
        items.push(s);
    }
    if items.is_empty() {
        obj.remove(key);
    } else {
        obj.insert(key.into(), json!(items));
    }
    Ok(())
}

fn set_string(obj: &mut Document, key: &str, val: &str) {
    if val.is_empty() {
        obj.remove(key);
    } else {
        obj.insert(key.into(), Value::String(val.into()));
    }
}

fn merge_logs(obj: &mut Document, old: &DaemonConfig, cfg: &DaemonConfig) -> Result<()> {
    let driver = cfg.log_driver.trim();
    let changed = driver != old.log_driver;
    if changed {
        ensure!(
            matches!(driver, "json-file" | "local" | "journald" | "none"),
            "unsupported logging driver"
        );
        set_string(obj, "log-driver", driver);
    }
    if !changed && old.log_max_size == cfg.log_max_size && old.log_max_file == cfg.log_max_file {
        return Ok(());
    }
    let mut options = obj
        .remove("log-opts")
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if matches!(driver, "json-file" | "local") {
        let size = cfg.log_max_size.trim();
        let count = cfg.log_max_file.trim();
        if !size.is_empty() && size != "-1" {
            let number = size.trim_end_matches(|c: char| c.is_ascii_alphabetic());
            let suffix = size[number.len()..].to_ascii_lowercase();
            ensure!(
                number.parse::<u64>().is_ok_and(|n| n > 0)
                    && matches!(
                        suffix.as_str(),
                        "" | "b" | "k" | "kb" | "m" | "mb" | "g" | "gb" | "t" | "tb"
                    ),
                "invalid log max-size"
            );
        }
        ensure!(
            count.is_empty() || count.parse::<u32>().is_ok_and(|n| n > 0),
            "invalid log max-file"
        );
        set_string(&mut options, "max-size", size);
        set_string(&mut options, "max-file", count);
    } else if changed {
        options.remove("max-size");
        options.remove("max-file");
    } else {
        anyhow::bail!("logging driver does not support file rotation");
    }
    if !options.is_empty() {
        obj.insert("log-opts".into(), Value::Object(options));
    }
    Ok(())
}

pub(super) fn merge(mut obj: Document, cfg: &DaemonConfig) -> Result<Document> {
    let old = read(&obj)?;
    if old.registry_mirrors != cfg.registry_mirrors {
        merge_list(&mut obj, "registry-mirrors", &cfg.registry_mirrors, |s| {
            s.strip_prefix("https://")
                .or_else(|| s.strip_prefix("http://"))
                .is_some_and(|host| {
                    !host.is_empty() && !host.starts_with('/') && !host.contains(['@', '?', '#'])
                })
        })?;
    }
    if old.insecure_registries != cfg.insecure_registries {
        merge_list(
            &mut obj,
            "insecure-registries",
            &cfg.insecure_registries,
            |s| {
                s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-:/[]".contains(&b))
            },
        )?;
    }
    for (key, before, after) in [
        ("live-restore", old.live_restore, cfg.live_restore),
        ("ipv6", old.ipv6, cfg.ipv6),
        ("ip6tables", old.ip6tables, cfg.ip6tables),
        ("iptables", old.iptables, cfg.iptables),
        ("debug", old.debug, cfg.debug),
    ] {
        if before != after {
            obj.insert(key.into(), json!(after));
        }
    }
    if old.fixed_cidr_v6 != cfg.fixed_cidr_v6 {
        set_string(&mut obj, "fixed-cidr-v6", cfg.fixed_cidr_v6.trim());
    }
    if old.cgroup_driver != cfg.cgroup_driver {
        let mut opts = list(&obj, "exec-opts")?;
        opts.retain(|s| cgroup_option(s).is_none());
        if !cfg.cgroup_driver.is_empty() {
            opts.push(format!("native.cgroupdriver={}", cfg.cgroup_driver));
        }
        if opts.is_empty() {
            obj.remove("exec-opts");
        } else {
            obj.insert("exec-opts".into(), json!(opts));
        }
    }
    if old.nvidia != cfg.nvidia {
        let runtimes = obj
            .entry("runtimes")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("expected a runtimes object")?;
        if cfg.nvidia {
            let path = super::executable("nvidia-container-runtime")
                .context("install the NVIDIA Container Runtime before enabling GPU support")?;
            runtimes.insert("nvidia".into(), json!({"path": path, "runtimeArgs": []}));
        } else {
            runtimes.remove("nvidia");
            if runtimes.is_empty() {
                obj.remove("runtimes");
            }
        }
    }
    merge_logs(&mut obj, &old, cfg)?;
    if cfg.data_root != old.data_root {
        set_string(&mut obj, "data-root", cfg.data_root.trim());
    }
    Ok(obj)
}

/// Both modes pass through the same safety checks, including removal of data-root.
pub(super) fn check(old: &Document, next: &Document, confirmed_root: Option<&str>) -> Result<()> {
    // Docker's decoder can match keys case-insensitively. Do not let alternate
    // spellings bypass the path, listener or TLS checks on the canonical keys.
    for key in [
        "data-root",
        "hosts",
        "tlsverify",
        "tls",
        "runtimes",
        "group",
    ] {
        ensure!(
            next.keys()
                .all(|k| k == key || !k.eq_ignore_ascii_case(key)),
            "use the canonical spelling of the Docker {key} option"
        );
    }
    for key in ["tls", "tlsverify"] {
        ensure!(
            old.get(key) != Some(&Value::Bool(true)) || next.get(key) == Some(&Value::Bool(true)),
            "cannot disable Docker API TLS protection"
        );
    }
    ensure!(
        old.get("group") == next.get("group"),
        "Docker socket group changes require host administration"
    );
    let before = read(old)?;
    let after = read(next)?;
    if before.data_root != after.data_root {
        let root = after.data_root.as_str();
        ensure!(
            confirmed_root == Some(root),
            "confirm the new Docker data directory"
        );
        ensure!(
            root.is_empty()
                || (root.starts_with('/')
                    && root.trim() == root
                    && root.len() <= 4096
                    && !root.chars().any(char::is_control)
                    && !root
                        .split('/')
                        .any(|component| matches!(component, "." | ".."))
                    && !root.trim_matches('/').is_empty()),
            "invalid data-root path"
        );
    }
    if before.fixed_cidr_v6 != after.fixed_cidr_v6 && !after.fixed_cidr_v6.is_empty() {
        let range = after.fixed_cidr_v6.parse::<crate::ops::ip::IpRange>()?;
        ensure!(
            range.address.is_ipv6()
                && range.prefix.is_some()
                && range.address == range.network()
                && !after.fixed_cidr_v6.contains(char::is_whitespace),
            "fixed-cidr-v6 must be an IPv6 network in CIDR notation"
        );
    }
    if old.get("exec-opts") != next.get("exec-opts") {
        let options = list(next, "exec-opts")?;
        let mut drivers = options.iter().filter_map(|s| cgroup_option(s));
        ensure!(
            matches!(drivers.next(), None | Some("systemd" | "cgroupfs"))
                && drivers.next().is_none(),
            "expected a single supported native.cgroupdriver option"
        );
    }
    if before.nvidia && !after.nvidia {
        ensure!(
            next.get("default-runtime").and_then(Value::as_str) != Some("nvidia"),
            "change default-runtime before removing the NVIDIA runtime"
        );
    }
    Ok(())
}
