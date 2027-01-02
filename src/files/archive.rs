mod extract;
pub(super) mod formats;
mod inspect;
mod job;
mod reader;
use super::staging::{Staging, ensure_absent};
use crate::ops::rename_exclusive;
use anyhow::{Context, Result, bail, ensure};
pub(super) use extract::Plan as ExtractionPlan;
pub(crate) use inspect::inspect_archive;
pub(crate) use job::Extraction;
use std::path::Path;

const MAX_ARCHIVE_ENTRIES: usize = 5_000;

/// Rejects absolute paths, drive prefixes, and `..` traversal components inside an archive.
pub(crate) fn validate_archive_member_path(member: &str) -> Result<()> {
    let trimmed = member.trim();
    ensure!(!trimmed.is_empty(), "empty archive entry");
    ensure!(
        !trimmed.starts_with('/') && !trimmed.starts_with('\\'),
        "archive contains absolute path: {trimmed}"
    );
    let normalized = trimmed.replace('\\', "/");
    if normalized.as_bytes().get(1) == Some(&b':') {
        bail!("archive contains Windows drive path: {trimmed}");
    }
    for seg in normalized.split('/') {
        ensure!(
            seg != "..",
            "archive contains path traversal (..): {trimmed}"
        );
    }
    Ok(())
}

/// Rejects symlink (`l`), hardlink (`h`), and special device (`c`, `b`, `p`) lines in `tar -tvf`.
pub(crate) fn validate_tar_verbose_line(line: &str) -> Result<()> {
    let first = line.chars().next().unwrap_or(' ');
    ensure!(
        matches!(first, '-' | 'd'),
        "archive contains disallowed entry type '{first}' (symlinks/devices are blocked)"
    );
    Ok(())
}

pub(super) fn compress_entry(src: &Path, dst: &Path, format: &str) -> Result<()> {
    let parent = src.parent().context("source has no parent directory")?;
    let name = src.file_name().context("invalid source name")?;
    ensure!(
        !dst.starts_with(src),
        "archive cannot be created inside its source"
    );
    ensure_absent(dst)?;
    let stage = Staging::new(dst.parent().context("missing archive parent")?)?;
    let format = formats::lookup(format)?;
    let output = stage.path().join("payload");
    let names = [std::path::PathBuf::from(name)];
    let file = super::create_private(&output)?;
    let status = format
        .command(parent, &names)
        .stdout(file.try_clone()?)
        .stdin(std::process::Stdio::null())
        .output()?;
    file.sync_all()?;
    drop(file);
    ensure!(
        status.status.success(),
        "archive creation failed: {}",
        String::from_utf8_lossy(&status.stderr).trim()
    );
    ensure!(
        output.symlink_metadata()?.is_file(),
        "archive creation produced no file"
    );
    rename_exclusive(&output, dst)?;
    Ok(())
}
