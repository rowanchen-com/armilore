//! Shared log file helpers, pagination defaults, and traversal-safe filename validation.

use crate::http::error::ApiError;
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

pub(super) async fn read_log_tail(
    path: &Path,
    tail: usize,
    search: &str,
) -> Result<(Vec<String>, u64), ApiError> {
    let meta = match tokio::fs::symlink_metadata(path).await {
        Ok(m) if m.is_file() => m,
        Ok(_) => return Err(ApiError::bad_request("not a regular log file")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((Vec::new(), 0)),
        Err(e) => return Err(ApiError::internal(e.to_string())),
    };
    let size = meta.len();
    let start = size.saturating_sub(MAX_TAIL_BYTES + 1);
    let mut f = tokio::fs::File::open(path)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    f.seek(std::io::SeekFrom::Start(start))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut bytes = Vec::new();
    f.take(MAX_TAIL_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let text = String::from_utf8_lossy(&bytes);
    let needle = search.trim().to_lowercase();
    let all_lines: Vec<String> = text
        .lines()
        .skip(usize::from(start > 0))
        .filter(|line| needle.is_empty() || line.to_lowercase().contains(&needle))
        .map(ToOwned::to_owned)
        .collect();
    let limit = tail.clamp(50, 2000);
    let slice_start = all_lines.len().saturating_sub(limit);
    Ok((all_lines[slice_start..].to_vec(), size))
}

pub(super) async fn truncate_regular_file(path: &Path) -> Result<(), ApiError> {
    match tokio::fs::symlink_metadata(path).await {
        Ok(m) if m.is_file() => {
            tokio::fs::OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(path)
                .await
                .map_err(|e| ApiError::internal(e.to_string()))?;
            Ok(())
        }
        Ok(_) => Err(ApiError::bad_request(
            "refusing to truncate non-regular file",
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(ApiError::not_found("log file no longer exists"))
        }
        Err(e) => Err(ApiError::internal(e.to_string())),
    }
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
