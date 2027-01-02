//! Collect published host ports without exposing Compose contents or parameters.
use crate::catalog::{InstalledAppInstance, instances::snapshots};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};
use yaml_serde::Value;

fn number(raw: &str) -> Option<u16> {
    let raw = raw.trim();
    raw.bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| raw.parse().ok())
        .flatten()
        .filter(|&n| n > 0)
}

// A literal ':' in an IPv6 address or a Compose variable's default is not
// the separator before the container port.
fn published_field(raw: &str) -> Option<&str> {
    let mut end = None;
    let mut depth = 0usize;
    for (i, ch) in raw.char_indices().rev() {
        match ch {
            '}' | ']' => depth += 1,
            '{' | '[' => depth = depth.checked_sub(1)?,
            ':' if depth == 0 => {
                if let Some(end) = end {
                    return Some(&raw[i + 1..end]);
                }
                end = Some(i);
            }
            _ => {}
        }
    }
    Some(&raw[..end?])
}

// Only resolve a whole published-port expression. Never interpolate unrelated
// Compose settings or the panel process environment into the public inventory.
fn resolve<'a>(raw: &'a str, env: &'a BTreeMap<String, String>) -> Option<&'a str> {
    let Some(variable) = raw.trim().strip_prefix('$') else {
        return Some(raw);
    };
    let variable = if let Some(value) = variable.strip_prefix('{') {
        value.strip_suffix('}')?
    } else {
        variable
    };
    let (key, fallback) = variable
        .split_once(":-")
        .or_else(|| variable.split_once('-'))
        .map_or((variable, None), |(key, value)| (key, Some(value)));
    env.get(key)
        .map(String::as_str)
        .filter(|v| !v.is_empty())
        .or(fallback)
}

fn mapping(port: &Value, env: &BTreeMap<String, String>, out: &mut BTreeSet<u16>) {
    let text = if let Some(raw) = port.as_str() {
        // [host IP:]published:target[/protocol]. A target alone has a dynamic host port.
        let Some(published) = published_field(raw) else {
            return;
        };
        published
    } else if let Some(raw) = port.get("published") {
        if let Some(n) = raw.as_u64() {
            if let Ok(n @ 1..) = u16::try_from(n) {
                out.insert(n);
            }
            return;
        }
        raw.as_str().unwrap_or_default()
    } else {
        return;
    };
    let Some(text) = resolve(text, env) else {
        return;
    };
    if let Some(n) = number(text) {
        out.insert(n);
    } else if let Some((start, end)) = text.split_once('-')
        && let (Some(start), Some(end)) = (number(start), number(end))
    {
        out.extend(start..=end);
    }
}

fn port_variables(dir: &Path) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    if let Ok(data) = snapshots::read_file(&dir.join(".env"), 256 * 1024) {
        for line in String::from_utf8_lossy(&data).lines() {
            if let Some((key, value)) = line.trim().split_once('=')
                && (key == "PORT" || key.ends_with("_PORT"))
            {
                env.insert(
                    key.to_owned(),
                    value.trim().trim_matches(['\'', '"']).to_owned(),
                );
            }
        }
    }
    env
}

pub(in crate::catalog::instances) fn instance_directory(
    root: &Path,
    name: &str,
) -> Option<PathBuf> {
    if !crate::docker::project_name(name) {
        return None;
    }
    let mut dir = root.to_path_buf();
    for part in ["docker", "apps", name] {
        dir.push(part);
        if !dir.symlink_metadata().ok()?.is_dir() {
            return None;
        }
    }
    Some(dir)
}

fn listeners(dir: &Path, out: &mut BTreeSet<u16>) {
    // Web providers declare an instance-local conf/nginx.conf in their contract.
    let conf = dir.join("conf");
    if !conf.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(data) = snapshots::read_file(&conf.join("nginx.conf"), 1024 * 1024) else {
        return;
    };
    for line in String::from_utf8_lossy(&data).lines() {
        let code = line.split('#').next().unwrap_or_default();
        for directive in code.split([';', '{', '}']) {
            let mut words = directive.split_whitespace();
            if words.next() == Some("listen")
                && let Some(address) = words.next()
                && !address.starts_with("unix:")
                && let Some(n) = address.rsplit(':').next().and_then(number)
            {
                out.insert(n);
            }
        }
    }
}

pub(super) fn published(
    root: &Path,
    item: &InstalledAppInstance,
    params: &BTreeMap<String, String>,
    compose: &str,
) -> Vec<u16> {
    let mut ports: BTreeSet<u16> = params
        .iter()
        .filter(|(key, _)| *key == "port" || key.ends_with("_port"))
        .filter_map(|(_, value)| number(value))
        .collect();
    // Unedited instances persist an empty override. Read their deployed template.
    let directory = || instance_directory(root, &item.name);
    let disk = if compose.trim().is_empty() {
        directory()
            .and_then(|dir| snapshots::read_file(&dir.join("docker-compose.yml"), 256 * 1024).ok())
    } else {
        None
    };
    let mut host = false;
    let env = std::cell::LazyCell::new(|| {
        directory()
            .as_deref()
            .map(port_variables)
            .unwrap_or_default()
    });
    if let Ok(doc) = yaml_serde::from_slice::<Value>(disk.as_deref().unwrap_or(compose.as_bytes()))
        && let Some(services) = doc.get("services").and_then(Value::as_mapping)
    {
        for service in services.values() {
            host |= service.get("network_mode").and_then(Value::as_str) == Some("host");
            if let Some(mappings) = service.get("ports").and_then(Value::as_sequence) {
                for port in mappings {
                    mapping(port, &env, &mut ports);
                }
            }
        }
    }
    if crate::catalog::web::is_server(&item.capabilities) {
        let http = params.get("http_port").and_then(|v| number(v));
        let https = params.get("https_port").and_then(|v| number(v));
        let defaults = crate::catalog::web::Listeners::default();
        if http.is_some() || https.is_some() {
            ports.extend([
                http.unwrap_or(defaults.http_port),
                https.unwrap_or(defaults.https_port),
            ]);
        } else if ports.is_empty() {
            // Legacy host-mode installs can predate listener parameters.
            // Keep the published defaults visible if the template is missing.
            if host && let Some(dir) = directory() {
                listeners(&dir, &mut ports);
            }
            if ports.is_empty() {
                ports.extend([defaults.http_port, defaults.https_port]);
            }
        }
    }
    ports.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_listeners_survive_missing_templates_and_merge_with_explicit_mappings() {
        let app = InstalledAppInstance {
            capabilities: vec!["web.nginx".into()],
            ..Default::default()
        };
        let ports = BTreeMap::from([
            ("http_port".into(), "8080".into()),
            ("https_port".into(), "9443".into()),
        ]);
        assert_eq!(published(Path::new("/"), &app, &ports, ""), [8080, 9443]);
        let compose = "services:\n  web:\n    ports: ['[::1]:8080:80', '127.0.0.1:8081:81']";
        assert_eq!(
            published(Path::new("/"), &app, &ports, compose),
            [8080, 8081, 9443]
        );
        assert_eq!(
            published(Path::new("/"), &app, &BTreeMap::new(), ""),
            [80, 443]
        );
    }
}
