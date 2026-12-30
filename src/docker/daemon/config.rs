//! The editor owns only these fields. Preserve all other daemon and log options.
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
    pub log_driver: String,
    pub log_max_size: String,
    pub log_max_file: String,
    pub data_root: String,
}

type Document = Map<String, Value>;
fn document(raw: &str) -> Result<Document> {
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

fn read(obj: &Document) -> Result<DaemonConfig> {
    let list = |key: &str| -> Result<Vec<String>> {
        match obj.get(key) {
            Some(value) => serde_json::from_value(value.clone())
                .with_context(|| format!("expected a string list for {key}")),
            None => Ok(vec![]),
        }
    };
    let flag = |key: &str| -> Result<bool> {
        match obj.get(key) {
            Some(v) => v
                .as_bool()
                .with_context(|| format!("expected boolean {key}")),
            None => Ok(false),
        }
    };
    let empty = Document::new();
    let options = match obj.get("log-opts") {
        Some(value) => value.as_object().context("expected a log-opts object")?,
        None => &empty,
    };
    Ok(DaemonConfig {
        registry_mirrors: list("registry-mirrors")?,
        insecure_registries: list("insecure-registries")?,
        live_restore: flag("live-restore")?,
        ipv6: flag("ipv6")?,
        log_driver: string(obj, "log-driver", "json-file")?,
        log_max_size: string(options, "max-size", "")?,
        log_max_file: string(options, "max-file", "")?,
        data_root: string(obj, "data-root", "")?,
    })
}

pub(super) fn parse_daemon_json(raw: &str) -> Result<DaemonConfig> {
    read(&document(raw)?)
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

pub(super) fn validate_and_merge_daemon_json(
    existing_raw: &str,
    cfg: &DaemonConfig,
) -> Result<String> {
    let mut obj = document(existing_raw)?;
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
    if old.live_restore != cfg.live_restore {
        obj.insert("live-restore".into(), json!(cfg.live_restore));
    }
    if old.ipv6 != cfg.ipv6 {
        obj.insert("ipv6".into(), json!(cfg.ipv6));
    }
    merge_logs(&mut obj, &old, cfg)?;
    let root = cfg.data_root.trim();
    if root != old.data_root {
        ensure!(
            root.is_empty()
                || (root.starts_with('/')
                    && root.len() <= 4096
                    && !root.chars().any(char::is_control)
                    && !root
                        .split('/')
                        .any(|component| matches!(component, "." | ".."))
                    && !root.trim_matches('/').is_empty()),
            "invalid data-root path"
        );
        set_string(&mut obj, "data-root", root);
    }
    Ok(serde_json::to_string_pretty(&obj)? + "\n")
}
