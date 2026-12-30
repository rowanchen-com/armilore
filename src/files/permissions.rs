//! Permission and ownership changes share the same workspace checks and writer lock as edits.
use super::{WRITER, resolve_mutation};
use crate::state::AppState;
use anyhow::{Result, ensure};
use serde_json::Value;
use std::path::Path;

pub(super) fn parse_octal_mode(raw: &str) -> Result<u32> {
    let trimmed = raw.trim();
    ensure!(
        (3..=4).contains(&trimmed.len()) && trimmed.bytes().all(|b| (b'0'..=b'7').contains(&b)),
        "mode must be 3 or 4 octal digits (e.g. 644 or 0755)"
    );
    let mode = u32::from_str_radix(trimmed, 8)?;
    ensure!(
        mode <= 0o777,
        "special setuid/setgid/sticky bits are not allowed"
    );
    Ok(mode)
}

pub(super) fn chmod(path: &Path, mode: &str) -> Result<()> {
    let bits = parse_octal_mode(mode)?;
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(bits))?;
        Ok(())
    }
}

fn targets(root: &Path, recursive: bool) -> Result<Vec<std::path::PathBuf>> {
    use std::{fs, os::unix::fs::MetadataExt};
    let device = root.symlink_metadata()?.dev();
    let mut paths = Vec::new();
    let mut stack = vec![root.to_owned()];
    while let Some(path) = stack.pop() {
        let meta = path.symlink_metadata()?;
        if meta.is_symlink() {
            continue;
        }
        ensure!(
            meta.dev() == device,
            "refusing to change permissions across a mount: {}",
            path.display()
        );
        ensure!(
            meta.is_dir() || meta.is_file(),
            "unsupported file type: {}",
            path.display()
        );
        if recursive && meta.is_dir() {
            for child in fs::read_dir(&path)? {
                ensure!(
                    paths.len() + stack.len() + 1 < super::MAX_SIZE_WALK,
                    "recursive limit exceeded"
                );
                let child = child?.path();
                if !super::internal_entry(&child) {
                    stack.push(child);
                }
            }
        }
        paths.push(path);
    }
    // Children first so tightening directory access never cuts off the traversal.
    paths.reverse();
    Ok(paths)
}

#[derive(serde::Deserialize)]
pub struct OwnershipRequest {
    pub path: String,
    is_dir: Option<bool>,
    #[serde(default)]
    mode: String,
    // A blank file_mode keeps ordinary files unchanged during a directory update.
    file_mode: Option<String>,
    #[serde(default)]
    owner: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    recursive: bool,
}

fn optional_mode(raw: &str) -> Result<Option<u32>> {
    if raw.trim().is_empty() {
        Ok(None)
    } else {
        parse_octal_mode(raw).map(Some)
    }
}

pub fn apply_ownership(state: &AppState, req: &OwnershipRequest) -> Result<Value> {
    let _lock = WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
    let target = resolve_mutation(state, &req.path, false)?;
    let directory_mode = optional_mode(&req.mode)?;
    let is_dir = target.symlink_metadata()?.is_dir();
    ensure!(
        req.is_dir.is_none_or(|expected| expected == is_dir),
        super::RevisionConflict
    );
    let recursive = req.recursive && is_dir;
    let file_mode = match &req.file_mode {
        Some(value) if recursive => optional_mode(value)?,
        Some(value) if !value.trim().is_empty() => {
            anyhow::bail!("file_mode requires recursive directory changes")
        }
        _ if recursive => None,
        _ => directory_mode,
    };
    let clean_owner = req.owner.trim();
    let clean_group = req.group.trim();
    for part in [clean_owner, clean_group] {
        if !part.is_empty() {
            ensure!(
                !part.starts_with('-')
                    && part.len() <= 64
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')),
                "invalid owner or group name: {part}"
            );
        }
    }
    ensure!(
        directory_mode.is_some()
            || file_mode.is_some()
            || !clean_owner.is_empty()
            || !clean_group.is_empty(),
        "specify mode, owner, or group"
    );
    {
        use std::{fs, os::unix::fs::PermissionsExt, process::Command};
        let paths = targets(&target, recursive)?;
        if !clean_owner.is_empty() || !clean_group.is_empty() {
            let spec = if clean_group.is_empty() {
                clean_owner.to_owned()
            } else {
                format!("{clean_owner}:{clean_group}")
            };
            for chunk in paths.chunks(64) {
                let out = Command::new("chown")
                    .args(["-h", "--", &spec])
                    .args(chunk)
                    .output()?;
                ensure!(
                    out.status.success(),
                    "chown failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                );
            }
        }
        if directory_mode.is_some() || file_mode.is_some() {
            for path in paths {
                let metadata = path.symlink_metadata()?;
                ensure!(
                    metadata.is_dir() || metadata.is_file(),
                    "path changed during permission update"
                );
                let mode = if metadata.is_dir() {
                    directory_mode
                } else {
                    file_mode
                };
                if let Some(bits) = mode {
                    fs::set_permissions(path, fs::Permissions::from_mode(bits))?;
                }
            }
        }
        Ok(serde_json::json!({"ok":true, "path":super::clean_path_str(&target)}))
    }
}
