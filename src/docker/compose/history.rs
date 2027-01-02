//! Private paired snapshots. Only a version identifier crosses the API, never an arbitrary path.
use super::{document::ProjectDocument, project_name};
use crate::{config::Layout, docker::storage::backups};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const KEEP: usize = 20;

#[derive(Serialize)]
pub(super) struct Version {
    id: String,
    created_at: u64,
    action: String,
}

fn parse(id: &str) -> Option<Version> {
    let mut parts = id.split('-');
    let (stamp, action, nonce) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some()
        || stamp.len() != 19
        || !stamp.bytes().all(|b| b.is_ascii_digit())
        || !matches!(action, "archive" | "edit" | "deploy")
        || nonce.len() != 32
        || !nonce.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    Some(Version {
        id: id.into(),
        created_at: stamp.parse::<u64>().ok()? / 1_000_000_000,
        action: action.into(),
    })
}

fn list(dir: &Path) -> Result<Vec<Version>> {
    let mut versions = vec![];
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_file()
                && let Some(version) = entry
                    .file_name()
                    .to_str()
                    .and_then(|s| s.strip_suffix(".json"))
                    .and_then(parse)
            {
                versions.push(version);
            }
        }
    }
    versions.sort_unstable_by(|a, b| b.id.cmp(&a.id));
    Ok(versions)
}

pub(super) fn versions(layout: &Layout, name: &str) -> Result<Vec<Version>> {
    ensure!(project_name(name), "invalid project name");
    list(&backups(layout, &["compose", name], false)?)
}

pub(super) fn names(layout: &Layout) -> Result<Vec<String>> {
    let dir = backups(layout, &["compose"], false)?;
    let mut names = vec![];
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir()
                && let Ok(name) = entry.file_name().into_string()
                && project_name(&name)
                && !list(&entry.path())?.is_empty()
            {
                names.push(name);
            }
        }
    }
    names.sort_unstable();
    Ok(names)
}

pub(super) fn get(layout: &Layout, name: &str, id: &str) -> Result<ProjectDocument> {
    ensure!(
        project_name(name) && parse(id).is_some(),
        "invalid Compose version"
    );
    let path = backups(layout, &["compose", name], false)?.join(format!("{id}.json"));
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= 4 * 1024 * 1024,
        "invalid Compose history file"
    );
    let bytes = crate::ops::reader::bytes(path)?;
    serde_json::from_slice(&bytes).context("unreadable Compose version")
}

pub(super) fn record(
    layout: &Layout,
    name: &str,
    reason: &str,
    doc: &ProjectDocument,
) -> Result<()> {
    ensure!(project_name(name), "invalid project name");
    let dir = backups(layout, &["compose", name], true)?;
    // Retrying a failed rollout must not evict useful history with repeated
    // snapshots of the same pair.
    if let Some(last) = list(&dir)?.first()
        && last.action == reason
        && get(layout, name, &last.id).is_ok_and(|previous| &previous == doc)
    {
        return Ok(());
    }
    let time = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let id = format!("{time:019}-{reason}-{}", uuid::Uuid::new_v4().simple());
    ensure!(parse(&id).is_some(), "invalid Compose history key");
    let data = serde_json::to_vec(doc)?;
    crate::ops::write_atomic(&dir.join(format!("{id}.json")), &data)?;
    // Older revisions are retired only after a complete replacement snapshot is durable.
    for old in list(&dir)?.into_iter().skip(KEEP) {
        if old.id != id
            && let Err(e) = fs::remove_file(dir.join(format!("{}.json", old.id)))
        {
            tracing::warn!("failed to rotate Compose snapshot for {name}: {e}");
        }
    }
    Ok(())
}
