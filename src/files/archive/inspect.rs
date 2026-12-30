//! Read the member names without extracting anything into the workspace.
use super::{
    MAX_ARCHIVE_ENTRIES, formats, validate_archive_member_path, validate_tar_verbose_line,
};
use crate::{files, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use std::{
    collections::VecDeque,
    fs::Metadata,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

pub(super) enum Format {
    Gzip(String),
    Bundle(&'static str),
}

// A tar listing can decompress the entire archive. Remember only the last
// few validated metadata revisions, never paths, names or archive payloads.
// Linux revisions include device, inode and ctime as well as length and mtime.
struct Preview {
    revision: String,
    tool: &'static str,
    at: Instant,
}

static PREVIEWS: Mutex<VecDeque<Preview>> = Mutex::new(VecDeque::new());

impl Format {
    fn detect(archive: &Path) -> Result<Self> {
        let name = archive
            .file_name()
            .and_then(|s| s.to_str())
            .context("invalid archive name")?;
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".gz") && !lower.ends_with(".tar.gz") {
            let stem = &name[..name.len() - 3];
            files::validate_filename(stem)?;
            return Ok(Self::Gzip(stem.to_owned()));
        }
        Ok(Self::Bundle(formats::reader(&lower)?))
    }

    fn entries(
        &self,
        archive: &Path,
        expected: &Metadata,
        check: &dyn Fn() -> Result<()>,
    ) -> Result<Vec<String>> {
        let tool = match self {
            Self::Gzip(name) => return Ok(vec![name.clone()]),
            Self::Bundle(tool) => *tool,
        };
        let members = super::reader::run(tool, "-tf", archive, expected, None, check)?;
        let mut paths = Vec::new();
        for (index, line) in members.lines().enumerate() {
            ensure!(index < MAX_ARCHIVE_ENTRIES, "too many archive entries");
            validate_archive_member_path(line)?;
            let relative = line.trim_start_matches("./");
            if !relative.is_empty() && relative != "." {
                paths.push(relative.to_owned());
            }
        }
        ensure!(!paths.is_empty(), "empty archive");
        Ok(paths)
    }

    pub(super) fn verify(
        archive: &Path,
        expected: &Metadata,
        check: &dyn Fn() -> Result<()>,
    ) -> Result<Self> {
        let format = Self::detect(archive)?;
        if let Self::Bundle(tool) = &format {
            let revision = ops::file_revision(expected)?;
            let listed = PREVIEWS.lock().is_ok_and(|items| {
                items.iter().any(|item| {
                    item.revision == revision
                        && item.tool == *tool
                        && item.at.elapsed() < Duration::from_secs(300)
                })
            });
            if !listed {
                format.entries(archive, expected, check)?;
            }
            for line in super::reader::run(tool, "-tvf", archive, expected, None, check)?.lines() {
                validate_tar_verbose_line(line)?;
            }
        }
        Ok(format)
    }
}

pub(crate) fn inspect_archive(
    state: &AppState,
    raw: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<serde_json::Value> {
    let (path, _, _) = files::resolve_download(state, raw)?;
    let before = path.symlink_metadata()?;
    let format = Format::detect(&path)?;
    let entries = format.entries(&path, &before, &|| {
        ensure!(!cancelled(), crate::tasks::Cancelled);
        Ok(())
    })?;
    ensure!(
        ops::metadata_unchanged(&before, &path.symlink_metadata()?)?,
        files::RevisionConflict
    );
    let revision = ops::file_revision(&before)?;
    if let Format::Bundle(tool) = format
        && let Ok(mut items) = PREVIEWS.lock()
    {
        items.truncate(15);
        items.push_front(Preview {
            revision: revision.clone(),
            tool,
            at: Instant::now(),
        });
    }
    Ok(serde_json::json!({"revision":revision,"entries":entries}))
}
