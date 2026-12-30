//! File operations on a running container. Only fixed commands are executed,
//! under the image's configured user. File contents never pass through argv.
mod entries;
mod transfer;

use super::{engine::Engine, hex_id, replacement};
use crate::config::Layout;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

const ACCESS: &str = "container.files.access";
const UNAVAILABLE: &str = "container.files.unavailable";
const PROTECTED: &str = "container.files.protected";
const CHANGED: &str = "container.files.changed";
const TRANSFER: &str = "container.files.transfer";
const SYSTEM_PATHS: [&str; 3] = ["/proc", "/dev", "/sys"];

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Operation {
    List,
    Size,
    Read,
    Save,
    Upload,
    Cancel,
    Remove,
    Mkdir,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    action: Operation,
    target: String,
    path: String,
    #[serde(default)]
    revision: String,
    #[serde(default)]
    offset: u64,
    #[serde(default)]
    total: u64,
    #[serde(default)]
    token: String,
    #[serde(default)]
    data: String,
    #[serde(default)]
    digest: String,
    #[serde(default)]
    confirm: String,
}

impl Request {
    pub(crate) fn writes(&self) -> bool {
        !matches!(
            self.action,
            Operation::List | Operation::Size | Operation::Read
        )
    }
    pub(crate) fn audit(&self) -> (&'static str, String, bool) {
        let event = match self.action {
            Operation::List => "container.files.list",
            Operation::Size => "container.files.size",
            Operation::Read => "container.files.read",
            Operation::Save => "container.files.save",
            Operation::Upload => "container.files.upload",
            Operation::Cancel => "container.files.cancel",
            Operation::Remove => "container.files.remove",
            Operation::Mkdir => "container.files.mkdir",
        };
        let record = match self.action {
            Operation::List | Operation::Size => false,
            Operation::Upload => self.offset.saturating_add(transfer::CHUNK as u64) >= self.total,
            Operation::Read => self.offset == 0,
            _ => true,
        };
        let path = format!("{} {}", self.target, self.path)
            .chars()
            .filter(|c| !c.is_control())
            .take(512)
            .collect();
        (event, path, record)
    }
    pub(crate) async fn run(&self, layout: &Layout) -> Result<Value> {
        use Operation::*;
        ensure!(hex_id(&self.target), UNAVAILABLE);
        ensure!(
            self.revision.len() <= 512 && !self.revision.chars().any(char::is_control),
            CHANGED
        );
        let id = self.target.as_str();
        let _lock = if self.writes() {
            let guard = timeout(Duration::from_secs(3), crate::ops::lock_resource("docker"))
                .await
                .context("Docker busy")?;
            replacement::guard(layout, id).await?;
            Some(guard)
        } else {
            None
        };
        let item = Engine::connect().await?.inspect(id).await?;
        ensure!(item["State"]["Status"] == "running", UNAVAILABLE);
        let working = item["Config"]["WorkingDir"]
            .as_str()
            .unwrap_or("")
            .trim_end_matches('/');
        let path = if matches!(self.action, List) && self.path.is_empty() {
            if valid_path(working) { working } else { "/" }
        } else {
            &self.path
        };
        ensure!(
            valid_path(path) && (path != "/" || matches!(self.action, List)),
            ACCESS
        );
        ensure!(
            !SYSTEM_PATHS.iter().any(|root| path == *root
                || path
                    .strip_prefix(*root)
                    .is_some_and(|rest| rest.starts_with('/'))),
            PROTECTED
        );
        let mut mounts = SYSTEM_PATHS
            .into_iter()
            .chain(["/etc/hosts", "/etc/hostname", "/etc/resolv.conf"])
            .map(String::from)
            .collect::<Vec<_>>();
        mounts.extend(
            item["Mounts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|m| m["Destination"].as_str().map(String::from)),
        );
        mounts.extend(
            item["HostConfig"]["Tmpfs"]
                .as_object()
                .into_iter()
                .flat_map(|v| v.keys().cloned()),
        );
        mounts.extend(
            item["HostConfig"]["Mounts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|m| m["Target"].as_str().map(String::from)),
        );
        if self.writes() {
            ensure!(!mounts.iter().any(|m| m == path), PROTECTED);
        }
        match self.action {
            List => return entries::list(id, path, &mounts).await,
            Size => return entries::size(id, path, &self.revision).await,
            Read => return self.read_chunk().await,
            Upload => return self.upload_chunk().await,
            Save => self.save_text().await?,
            Cancel => self.cancel_upload().await?,
            Mkdir => entries::mkdir(id, path).await?,
            Remove => {
                ensure!(self.confirm == path, "confirm container path");
                entries::remove(id, path, &self.revision, &mounts).await?;
            }
        }
        Ok(json!({"success":true}))
    }
}

fn valid_path(path: &str) -> bool {
    if path == "/" {
        return true;
    }
    path.len() <= 4096
        && !path.chars().any(char::is_control)
        && path.strip_prefix('/').is_some_and(|rest| {
            rest.split('/')
                .all(|s| !matches!(s, "" | "." | "..") && s.len() <= 255)
        })
}

const PROLOGUE: &str = r#"
set -eu
export LC_ALL=C
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
check_dir() {
    [ -d "$1" ] && [ "$(cd -P "$1" && pwd -P)" = "$1" ] || exit 21
}
check_revision() {
    check_dir "$(dirname "$1")"
    [ "$(stat -c '%d:%i:%f:%s:%Y:%Z:%y:%z' "$1")" = "$2" ] || exit 22
}
"#;

// Even a misbehaving in-container utility cannot fill the panel's memory or
// inject diagnostic text into the audit log. Use a binary stream without a PTY.
async fn exec(
    id: &str,
    script: &'static str,
    args: &[&str],
    input: &[u8],
    limit: usize,
) -> Result<Vec<u8>> {
    let mut child = Command::new("docker")
        .args(["exec", "-i", "--workdir", "/", id, "/bin/sh", "-c"])
        .arg(format!("{PROLOGUE}\n{script}"))
        .arg("sh")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .context(UNAVAILABLE)?;
    let mut stdin = child.stdin.take().context(UNAVAILABLE)?;
    let mut stdout = child
        .stdout
        .take()
        .context(UNAVAILABLE)?
        .take(limit as u64 + 1);
    let mut result = Vec::new();
    let status = timeout(Duration::from_secs(45), async {
        let writer = async move {
            let status = stdin.write_all(input).await;
            drop(stdin);
            status
        };
        let reader = async {
            stdout.read_to_end(&mut result).await?;
            ensure!(result.len() <= limit, TRANSFER);
            Ok::<_, anyhow::Error>(())
        };
        let (_, write_status) =
            tokio::try_join!(reader, async { Ok::<_, anyhow::Error>(writer.await) })?;
        let status = child.wait().await?;
        if status.success() {
            write_status.context(TRANSFER)?;
        }
        Ok::<_, anyhow::Error>(status)
    })
    .await
    .context(TRANSFER)??;
    if !status.success() {
        bail!(match status.code() {
            Some(22) => CHANGED,
            Some(24) => "container.files.exists",
            Some(25) => PROTECTED,
            Some(26) => TRANSFER,
            Some(125..=127) => UNAVAILABLE,
            _ => ACCESS,
        });
    }
    Ok(result)
}
