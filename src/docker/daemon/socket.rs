//! Keep the standard Docker endpoint for the panel, CLI and Compose. A second
//! local endpoint belongs to either socket activation or dockerd, never both.
use super::config::{Document, list};
use crate::ops::bounded_output;
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    fs,
    os::unix::{
        fs::{FileTypeExt, MetadataExt},
        net::{UnixListener, UnixStream},
    },
    path::Path,
};
use tokio::process::Command;

pub(super) const DEFAULT: &str = "unix:///var/run/docker.sock";
pub(super) const DROP_IN: &str = "/etc/systemd/system/docker.socket.d/90-armilore.conf";
const HEADER: &str = "# Managed by Armilore\n";

fn standard(host: &str) -> bool {
    matches!(host, DEFAULT | "unix:///run/docker.sock")
}

pub(super) fn selected(hosts: &[String]) -> String {
    hosts
        .iter()
        .find(|h| h.starts_with("unix://") && !standard(h))
        .cloned()
        .unwrap_or_else(|| DEFAULT.to_owned())
}

fn path(host: &str) -> Result<&str> {
    let path = host
        .strip_prefix("unix://")
        .context("expected a Unix socket URL")?;
    let name = path
        .strip_prefix("/run/")
        .or_else(|| path.strip_prefix("/var/run/"))
        .context("Docker socket must be below /run or /var/run")?;
    ensure!(
        path.len() < 108
            && name.ends_with(".sock")
            && name.split('/').all(|segment| !segment.is_empty()
                && !matches!(segment, "." | "..")
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))),
        "invalid Docker socket path"
    );
    Ok(path)
}

fn drop_in(host: &str) -> Result<String> {
    if standard(host) {
        return Ok(HEADER.into());
    }
    let path = path(host)?;
    Ok(format!(
        "{HEADER}[Socket]\nListenStream={path}\nRemoveOnStop=yes\n"
    ))
}

pub(super) fn managed(content: Option<&str>) -> Result<Option<String>> {
    let Some(content) = content.filter(|text| *text != HEADER) else {
        return Ok(None);
    };
    let path = content
        .lines()
        .find_map(|s| s.strip_prefix("ListenStream="))
        .context("unrecognized Armilore Docker socket override")?;
    let host = format!("unix://{path}");
    ensure!(
        drop_in(&host)? == content,
        "Docker socket override was externally modified"
    );
    Ok(Some(host))
}

fn preflight(host: &str) -> Result<()> {
    let path = Path::new(path(host)?);
    let parent = path.parent().context("missing Docker socket directory")?;
    let canonical = parent
        .canonicalize()
        .context("Docker socket directory does not exist")?;
    let normalized = parent
        .strip_prefix("/var/run")
        .map_or_else(|_| parent.to_owned(), |p| Path::new("/run").join(p));
    ensure!(
        canonical == normalized,
        "Docker socket directory cannot contain symlinks"
    );
    for ancestor in canonical.ancestors() {
        let meta = fs::symlink_metadata(ancestor)?;
        ensure!(
            meta.is_dir() && meta.uid() == 0 && meta.mode() & 0o022 == 0,
            "Docker socket directory must be protected and owned by root"
        );
    }
    // bind(2) fails for any occupied pathname, including a dangling symlink.
    // Never let dockerd unlink an unrelated existing file at this address.
    let listener =
        UnixListener::bind(path).context("Docker socket address is occupied or not writable")?;
    let connected = UnixStream::connect(path);
    fs::remove_file(path)?;
    drop(listener);
    connected.context("Docker socket is unreachable")?;
    Ok(())
}

pub(super) async fn probe(host: &str, query: &str, format: &str) -> Result<String> {
    let meta = fs::symlink_metadata(path(host)?)?;
    ensure!(
        meta.file_type().is_socket() && meta.uid() == 0 && meta.mode() & 0o007 == 0,
        "Docker socket is not a protected root-owned socket"
    );
    // The full info response includes client plugins and can exceed the 8 KiB probe limit.
    let (bytes, truncated) = crate::ops::capture_output(
        Command::new("docker")
            .env_remove("DOCKER_CONTEXT")
            .env_remove("DOCKER_HOST")
            .args(["--host", host, query, "--format", format]),
        5,
        512 * 1024,
    )
    .await
    .context("cannot reach the local Docker engine")?;
    ensure!(!truncated, "Docker engine response too large");
    let result = String::from_utf8(bytes)?.trim().to_owned();
    ensure!(!result.is_empty(), "Docker engine did not respond");
    Ok(result)
}

async fn socket_activation() -> Result<bool> {
    let command = bounded_output(
        Command::new("systemctl").args([
            "show",
            "--property=ExecStart",
            "--value",
            "docker.service",
        ]),
        5,
    )
    .await?;
    ensure!(
        !command.is_empty(),
        "cannot determine Docker service arguments"
    );
    let mut args = command.split_whitespace();
    let mut activated = false;
    while let Some(arg) = args.next() {
        let value = match arg {
            "-H" | "--host" => args.next(),
            _ => arg
                .strip_prefix("--host=")
                .or_else(|| arg.strip_prefix("-H")),
        };
        if let Some(value) = value {
            ensure!(
                matches!(value.trim_start_matches('='), "fd://" | "fd://*"),
                "Docker service already sets a different --host"
            );
            activated = true;
        }
    }
    Ok(activated)
}

pub(super) struct Change {
    pub drop_in: Option<String>,
    hosts: Vec<String>,
}

impl Change {
    pub(super) async fn verify(&self) -> Result<()> {
        let engine = probe(DEFAULT, "info", "{{.ID}}").await?;
        for host in &self.hosts {
            ensure!(
                probe(host, "info", "{{.ID}}").await? == engine,
                "Docker sockets do not reach the same engine"
            );
        }
        Ok(())
    }
}

pub(super) async fn plan(
    original: &Document,
    next: &mut Document,
    managed: Option<&str>,
    requested: Option<&str>,
    restart: bool,
) -> Result<Option<Change>> {
    let old = list(original, "hosts")?;
    let selected = selected(&old);
    let current = managed.unwrap_or(&selected);
    let new = requested.filter(|host| *host != current);
    let raw_change = original.get("hosts") != next.get("hosts");
    if new.is_none() && !raw_change {
        return Ok(None);
    }
    ensure!(restart, "restart Docker when changing socket addresses");
    let activated = socket_activation().await?;
    if activated {
        ensure!(
            !raw_change && !next.contains_key("hosts"),
            "docker.service sets -H fd://; configure its socket in Basic settings"
        );
        let host = new.context("missing Docker socket address")?;
        let mut hosts = Vec::new();
        if !standard(host) {
            preflight(host)?;
            hosts.push(host.to_owned());
        }
        return Ok(Some(Change {
            drop_in: Some(drop_in(host)?),
            hosts,
        }));
    }
    ensure!(
        managed.is_none(),
        "Docker socket activation was changed outside Armilore"
    );
    if let Some(host) = new {
        let mut hosts = old.clone();
        hosts.retain(|h| standard(h) || h != current);
        if !hosts.iter().any(|h| standard(h)) {
            hosts.push(DEFAULT.to_owned());
        }
        if !standard(host) {
            hosts.insert(0, host.to_owned());
        }
        next.insert("hosts".into(), json!(hosts));
    }
    let hosts = list(next, "hosts")?;
    ensure!(
        hosts.is_empty() || hosts.iter().any(|h| standard(h)),
        "keep unix:///var/run/docker.sock available"
    );
    let mut added = Vec::new();
    for host in &hosts {
        if !standard(host) && !old.contains(host) {
            // The editor never enables new TCP, abstract or inherited listeners.
            preflight(host)?;
            added.push(host.clone());
        }
    }
    Ok(Some(Change {
        drop_in: None,
        hosts: added,
    }))
}
