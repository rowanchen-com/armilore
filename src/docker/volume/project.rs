//! Persistent mounts for managed Compose projects. Read inventory
//! through Docker and transfer volume data without accessing its private tree.
mod storage;
use super::{inventory, snapshots, transfer};
use crate::docker::{engine::Engine, valid_name};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    path::{Path, PathBuf},
};
pub(crate) use storage::{Extra, Storage};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Mount {
    pub volume: bool,
    pub source: String,
    pub target: String,
    pub writable: bool,
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

pub(crate) async fn mounts(
    instance: &str,
    id: &str,
    root: &Path,
    shared: &[PathBuf],
) -> Result<(Vec<Mount>, Vec<Mount>)> {
    let engine = Engine::connect().await?;
    let list = engine.containers().await?;
    let project = format!("armilore-{instance}");
    let mut members = list
        .iter()
        .filter(|c| c["Labels"]["com.docker.compose.project"] == project);
    ensure!(
        members.next().is_some_and(|c| c["Id"] == id) && members.next().is_none(),
        "expected a single managed project member"
    );
    let details = engine.inspect(id).await?;
    ensure!(details["Id"] == id, "managed container changed");
    let mut paths = vec![root.to_owned()];
    let out = mounted(&details, &mut paths)?;
    // Same-path shared runtime mounts are checked for drift, never archived
    // or replaced as part of a single application's private state.
    let (shared, private): (Vec<_>, Vec<_>) = out.into_iter().partition(|mount| {
        !mount.volume
            && mount.source == mount.target
            && shared.iter().any(|path| path == Path::new(&mount.source))
    });
    paths.retain(|p| !shared.iter().any(|m| p == Path::new(&m.source)));
    exclusive(&list, &[id], &private, &paths)?;
    Ok((private, shared))
}

pub(in crate::docker) fn mounted(
    details: &serde_json::Value,
    paths: &mut Vec<PathBuf>,
) -> Result<Vec<Mount>> {
    let mut out = Vec::new();
    for mount in details["Mounts"]
        .as_array()
        .context("missing container mounts")?
    {
        let volume = match mount["Type"].as_str() {
            Some("tmpfs") => continue,
            Some("volume") => true,
            Some("bind") => false,
            _ => anyhow::bail!("unsupported persistent mount type"),
        };
        let path = PathBuf::from(mount["Source"].as_str().context("missing mount path")?);
        let source = if volume {
            mount["Name"]
                .as_str()
                .filter(|s| valid_name(s))
                .context("invalid Docker volume name")?
        } else {
            ensure!(
                path.is_absolute() && path.canonicalize()? == path,
                "use a direct application data path"
            );
            path.to_str().context("invalid bind path")?
        }
        .to_owned();
        paths.push(path);
        out.push(Mount {
            volume,
            source,
            target: mount["Destination"]
                .as_str()
                .context("missing mount destination")?
                .to_owned(),
            writable: mount["RW"].as_bool().context("missing mount access mode")?,
        });
    }
    out.sort_by(|a, b| a.target.cmp(&b.target));
    Ok(out)
}

// A volume can be shared between services in the same archive. Any other
// consumer, including a stopped one, must keep sole control of its data.
pub(in crate::docker) fn exclusive(
    list: &[serde_json::Value],
    ids: &[&str],
    out: &[Mount],
    paths: &[PathBuf],
) -> Result<()> {
    for other in list
        .iter()
        .filter(|c| !c["Id"].as_str().is_some_and(|id| ids.contains(&id)))
    {
        for m in other["Mounts"].as_array().into_iter().flatten() {
            if m["Type"] == "tmpfs" {
                continue;
            }
            let named = m["Type"] == "volume"
                && out
                    .iter()
                    .any(|entry| entry.volume && m["Name"] == entry.source);
            let path = m["Source"]
                .as_str()
                .map(PathBuf::from)
                .filter(|p| p.is_absolute());
            let shared = path.is_some_and(|p| {
                let resolved = p.canonicalize().unwrap_or(p);
                paths.iter().any(|v| overlaps(v, &resolved))
            });
            ensure!(
                !named && !shared,
                "storage is shared with container {}",
                other["Names"][0].as_str().unwrap_or("unknown")
            );
        }
    }
    Ok(())
}

pub(super) fn record(volume: &serde_json::Value) -> Option<i64> {
    let label = volume["Labels"][transfer::SNAPSHOT].as_str()?;
    let (id, token) = label
        .strip_prefix("app-")
        .or_else(|| label.strip_prefix("compose-"))?
        .split_once('-')?;
    let uuid = uuid::Uuid::parse_str(token).ok()?;
    let prefix = format!("armilore-restore-{}-", uuid.simple());
    volume["Name"]
        .as_str()?
        .strip_prefix(&prefix)?
        .parse::<usize>()
        .ok()?;
    id.parse::<i64>().ok().filter(|v| *v > 0)
}

pub(crate) async fn revision(name: &str) -> Result<String> {
    let volume = Engine::connect().await?.volume(name).await?;
    ensure!(
        volume["Name"] == name && inventory::local(&volume),
        "only local volumes without driver options can be archived: {name}"
    );
    inventory::revision(&volume)
}

pub(crate) async fn bytes(names: &[&str]) -> Result<u64> {
    if names.is_empty() {
        return Ok(0);
    }
    let volumes = Engine::connect().await?.volumes(true).await?;
    let mut total = 0u64;
    for name in names {
        let size = volumes
            .iter()
            .find(|v| v["Name"] == *name)
            .and_then(|v| v["UsageData"]["Size"].as_u64())
            .context("cannot measure application volume")?;
        total = total.saturating_add(size);
    }
    Ok(total)
}

pub(crate) async fn export(name: &str, revision: &str, path: &Path) -> Result<u64> {
    let (_, file, size) = transfer::export(
        name,
        revision,
        |_| {
            Ok((
                (),
                File::options()
                    .create_new(true)
                    .write(true)
                    .read(true)
                    .open(path)?,
            ))
        },
        &|_| {},
    )
    .await?;
    tokio::task::spawn_blocking(move || snapshots::verify(file)).await??;
    Ok(size)
}

pub(crate) async fn import(name: &str, backup: &str, bytes: u64, path: &Path) -> Result<String> {
    let file = crate::ops::reader::open(path)?;
    let (file, _) = tokio::task::spawn_blocking(move || snapshots::verify(file)).await??;
    transfer::import(name, backup, bytes, &file, &|_| {}).await
}
