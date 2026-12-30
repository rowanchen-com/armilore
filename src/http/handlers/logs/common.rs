//! Shared log file helpers, pagination defaults, and traversal-safe filename validation.

use crate::http::error::{ApiError, ApiResult, ok_json};
use axum::http::HeaderValue;
use serde::Serialize;
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

pub(super) const MAX_TAIL_BYTES: u64 = 512 * 1024;

pub(super) fn default_page() -> i64 {
    1
}

pub(super) fn default_page_size() -> i64 {
    20
}

pub(super) fn default_page_usize() -> usize {
    1
}

pub(super) fn default_tail() -> usize {
    500
}

pub(super) fn escape_like(search: &str) -> String {
    format!(
        "%{}%",
        search
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_")
    )
}

pub(super) fn validate_log_filename(name: &str) -> Result<&str, ApiError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.chars().any(|ch| ch.is_control() || ch == ':')
        || !trimmed.ends_with(".log")
    {
        return Err(ApiError::bad_request("invalid log file name"));
    }
    Ok(trimmed)
}

struct OpenLog {
    file: tokio::fs::File,
    meta: std::fs::Metadata,
}

async fn open_log(path: &Path, write: bool) -> Result<Option<OpenLog>, ApiError> {
    let mut options = tokio::fs::OpenOptions::new();
    options.read(!write).write(write);
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    // Open without truncating, then inspect the same descriptor used for I/O.
    let open = async {
        let before = tokio::fs::symlink_metadata(path).await?;
        if !before.is_file() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        let file = options.open(path).await?;
        let meta = file.metadata().await?;
        if !meta.is_file() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        Ok::<_, std::io::Error>(OpenLog { file, meta })
    };
    match open.await {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidInput => {
            Err(ApiError::bad_request("not a regular log file"))
        }
        Err(e) => Err(ApiError::internal(e.to_string())),
    }
}

#[derive(Default, Serialize)]
pub(super) struct LogTail {
    pub lines: Vec<String>,
    size: u64,
    truncated: bool,
    pub(super) revision: Option<String>,
}

pub(super) fn tail_response(tail: Option<LogTail>, fields: impl Serialize) -> ApiResult {
    #[derive(Serialize)]
    struct Page<T> {
        #[serde(flatten)]
        fields: T,
        #[serde(flatten)]
        tail: LogTail,
    }
    let mut response = ok_json(tail.map(|tail| Page { fields, tail }))?;
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(response)
}

/// A matching revision means the viewer can retain its current page. A
/// missing file must still return an empty page so stale records disappear.
pub(super) async fn read_log_tail(
    path: &Path,
    tail: usize,
    search: &str,
    known: Option<&str>,
) -> Result<Option<LogTail>, ApiError> {
    let Some(OpenLog { mut file, meta }) = open_log(path, false).await? else {
        return Ok(Some(LogTail::default()));
    };
    let revision = crate::ops::file_revision(&meta)?;
    if known == Some(revision.as_str()) {
        return Ok(None);
    }
    let size = meta.len();
    let start = size.saturating_sub(MAX_TAIL_BYTES + 1);
    file.seek(std::io::SeekFrom::Start(start))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut bytes = Vec::with_capacity((size - start) as usize);
    file.take(size - start)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    // Discard the first partial record, unless the entire window is one long line.
    let offset = if start > 0 {
        bytes
            .iter()
            .position(|b| *b == b'\n')
            .map(|i| i + 1)
            .filter(|i| *i < bytes.len())
            .unwrap_or(0)
    } else {
        0
    };
    let text = String::from_utf8_lossy(&bytes[offset..]);
    let needle = search.trim().to_lowercase();
    let limit = tail.clamp(50, 2000);
    let mut lines: Vec<_> = text
        .lines()
        .rev()
        .filter(|line| needle.is_empty() || line.to_lowercase().contains(&needle))
        .take(limit + 1)
        .map(ToOwned::to_owned)
        .collect();
    let truncated = start > 0 || lines.len() > limit;
    lines.truncate(limit);
    lines.reverse();
    Ok(Some(LogTail {
        lines,
        size,
        truncated,
        revision: Some(revision),
    }))
}

pub(super) async fn download_log(
    download: crate::http::download::Download,
    path: &Path,
    name: &str,
) -> ApiResult {
    let log = open_log(path, false)
        .await?
        .ok_or_else(|| ApiError::not_found("log file no longer exists"))?;
    download.send_log(log.file, name, log.meta.len())
}

pub(super) async fn truncate_regular_file(path: &Path) -> Result<(), ApiError> {
    let log = open_log(path, true)
        .await?
        .ok_or_else(|| ApiError::not_found("log file no longer exists"))?;
    log.file
        .set_len(0)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_log_filenames_against_traversal() {
        assert!(validate_log_filename("armilore-2026-12-25.log").is_ok());
        assert!(validate_log_filename("../panel.json").is_err());
        assert!(validate_log_filename("sub/a.log").is_err());
        assert!(validate_log_filename("evil.txt").is_err());
    }
}
