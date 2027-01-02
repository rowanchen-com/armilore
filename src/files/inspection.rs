//! Lightweight properties, bounded list estimates and explicit content scans.
mod size;

use super::{RevisionConflict, entry_info, resolve};
use crate::{ops, state::AppState};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path, time::UNIX_EPOCH};

// Resolve local names only when opening properties. Missing accounts (e.g.
// network users) retain their numeric IDs. Never return other account fields.
fn local_name(database: &str, id: u32) -> Option<String> {
    use std::io::{BufRead, BufReader};
    let reader = BufReader::new(crate::ops::reader::open(database).ok()?);
    for line in reader.lines().map_while(std::io::Result::ok) {
        let mut fields = line.split(':');
        let name = fields.next()?;
        if fields.nth(1).and_then(|field| field.parse::<u32>().ok()) == Some(id) {
            return Some(name.to_owned());
        }
    }
    None
}

pub(crate) fn properties(state: &AppState, raw: &str) -> Result<Value> {
    let path = resolve(state, raw, false)?;
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_file() || meta.is_dir(), "unsupported file type");
    let mut info = entry_info(&path, &meta)?;
    let created = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    info["created"] = json!(created.map(|d| d.as_secs()));
    {
        use std::os::unix::fs::MetadataExt;
        info["owner"] = json!(local_name("/etc/passwd", meta.uid()));
        info["group"] = json!(local_name("/etc/group", meta.gid()));
    }
    if meta.is_file() {
        info["mime"] = json!(
            mime_guess::from_path(&path)
                .first_or_octet_stream()
                .essence_str()
        );
        {
            use std::os::unix::fs::MetadataExt;
            info["allocated"] = json!(meta.blocks().saturating_mul(512));
            info["links"] = json!(meta.nlink());
        }
    }
    Ok(info)
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "lowercase")]
pub(crate) enum Inspection {
    Sha256 { path: String, revision: String },
    Size { path: String, revision: String },
    Recovery { id: String },
}

#[derive(Default, Serialize)]
pub(crate) struct Counts {
    bytes: u64,
    files: u64,
    dirs: u64,
    skipped: u64,
    truncated: bool,
    allocated: u64,
}

pub(crate) fn directory_size(
    state: &AppState,
    raw: &str,
    cancelled: impl Fn() -> bool,
) -> Result<Value> {
    let path = resolve(state, raw, false)?;
    let counts = size::measure(state, &path, true, |_| {
        ensure!(!cancelled(), "directory estimate cancelled");
        Ok(())
    })?;
    let mut info = serde_json::to_value(counts)?;
    info["path"] = json!(super::clean_path_str(&path));
    Ok(info)
}

impl Inspection {
    pub(crate) fn run(
        self,
        state: &AppState,
        report: impl FnMut(&Counts) -> Result<()>,
    ) -> Result<Value> {
        let (path, revision, hash) = match self {
            Self::Recovery { id } => (super::recovery::directory(state, &id)?, None, false),
            Self::Size { path, revision } => (resolve(state, &path, false)?, Some(revision), false),
            Self::Sha256 { path, revision } => {
                (resolve(state, &path, false)?, Some(revision), true)
            }
        };
        let before = path.symlink_metadata()?;
        if let Some(expected) = revision {
            ensure!(ops::file_revision(&before)? == expected, RevisionConflict);
        }
        let result = if hash {
            let digest = checksum(&path, &before, report)?;
            json!({"bytes":before.len(),"digest":digest})
        } else {
            serde_json::to_value(size::measure(state, &path, false, report)?)?
        };
        // Replacing a name while the old descriptor is open must invalidate the result.
        ensure!(
            path.symlink_metadata()
                .is_ok_and(|m| ops::metadata_unchanged(&before, &m).unwrap_or(false)),
            RevisionConflict
        );
        Ok(result)
    }
}

pub(crate) fn checked_sha256(
    path: &Path,
    revision: &str,
    size: u64,
    mut progress: impl FnMut(u64) -> Result<()>,
) -> Result<String> {
    let before = path.symlink_metadata()?;
    ensure!(
        before.is_file() && before.len() == size && ops::file_revision(&before)? == revision,
        RevisionConflict
    );
    let digest = checksum(path, &before, |counts| progress(counts.bytes))?;
    ensure!(
        ops::metadata_unchanged(&before, &path.symlink_metadata()?)?,
        RevisionConflict
    );
    Ok(digest)
}

fn checksum(
    path: &Path,
    before: &fs::Metadata,
    mut report: impl FnMut(&Counts) -> Result<()>,
) -> Result<String> {
    ensure!(before.is_file(), "expected a regular file");
    let mut file = super::open_regular(path)?;
    ensure!(
        ops::metadata_unchanged(before, &file.metadata()?)?,
        RevisionConflict
    );
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    let mut counts = Counts::default();
    while counts.bytes < before.len() {
        report(&counts)?;
        let wanted = (before.len() - counts.bytes).min(buffer.len() as u64) as usize;
        let n = file.read(&mut buffer[..wanted])?;
        ensure!(n != 0, RevisionConflict);
        hash.update(&buffer[..n]);
        counts.bytes += n as u64;
    }
    // Some virtual files report zero bytes but return generated data. Never
    // return the empty file digest for these or the prefix digest of a growing file.
    ensure!(
        file.read(&mut buffer[..1])? == 0 && ops::metadata_unchanged(before, &file.metadata()?)?,
        RevisionConflict
    );
    report(&counts)?;
    Ok(hex::encode(hash.finalize()))
}
