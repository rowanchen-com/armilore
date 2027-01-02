//! Shared attachment responses for regular files, snapshots and application archives.
mod transfer;
use super::error::{ApiError, ApiResult};
use crate::db::Database;
use crate::ops::stream::FileRead;
use axum::{
    body::Body,
    http::{HeaderMap, Method, Response, StatusCode, header},
};
use std::{io::SeekFrom, path::Path};
use tokio::{fs::File, io::AsyncSeekExt};
use transfer::Audit;

pub(super) async fn open(path: &Path) -> Result<File, ApiError> {
    let before = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| ApiError::not_found("file not found"))?;
    if !before.is_file() {
        return Err(ApiError::bad_request("expected a regular file"));
    }
    let path = path.to_owned();
    let file = tokio::task::spawn_blocking(move || crate::ops::reader::open(path))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map(File::from_std)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let after = file
        .metadata()
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    if !crate::ops::metadata_unchanged(&before, &after)? {
        return Err(ApiError::bad_request("file changed before download"));
    }
    Ok(file)
}

enum Selection {
    Whole,
    Partial(u64, u64),
    Unsatisfiable,
}

// Ignore unsupported units, malformed and multipart ranges. Only a syntactically
// valid range with no overlap calls for a 416 response.
fn selection(headers: &HeaderMap, size: u64, etag: &str) -> Selection {
    use Selection::*;
    if headers
        .get(header::IF_RANGE)
        .is_some_and(|tag| tag.as_bytes() != etag.as_bytes())
        || headers.get_all(header::RANGE).iter().count() != 1
    {
        return Whole;
    }
    let Some((unit, range)) = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split_once('='))
    else {
        return Whole;
    };
    if !unit.eq_ignore_ascii_case("bytes") {
        return Whole;
    }
    let Some((start, end)) = range.trim().split_once('-') else {
        return Whole;
    };
    if !start.bytes().chain(end.bytes()).all(|v| v.is_ascii_digit())
        || (start.is_empty() && end.is_empty())
    {
        return Whole;
    }
    if size == 0 {
        return Unsatisfiable;
    }
    if start.is_empty() {
        let len = end.parse::<u64>().unwrap_or(u64::MAX).min(size);
        return if len == 0 {
            Unsatisfiable
        } else {
            Partial(size - len, size - 1)
        };
    }
    let first = start.parse::<u64>().unwrap_or(u64::MAX);
    let last = end.parse::<u64>().unwrap_or(u64::MAX);
    if first > last {
        Whole
    } else if first >= size {
        Unsatisfiable
    } else {
        Partial(first, last.min(size - 1))
    }
}

#[derive(serde::Deserialize)]
pub struct Version {
    pub revision: Option<String>,
}

pub(super) struct Download {
    method: Method,
    headers: HeaderMap,
    audit: Option<Audit>,
}

impl Download {
    pub(super) fn new(
        db: &Database,
        scope: &'static str,
        target: &str,
        actor: String,
        method: Method,
        headers: HeaderMap,
    ) -> Self {
        let audit = (method != Method::HEAD).then(|| Audit {
            db: db.clone(),
            scope,
            target: target.to_owned(),
            actor,
            ip: super::extract::client_ip(&headers),
            status: "failed",
        });
        Self {
            method,
            headers,
            audit,
        }
    }

    /// Live logs can grow between HEAD and GET. Always export the length
    /// observed on this open descriptor, without an immutable ETag or resume.
    pub(super) fn send_log(self, file: File, name: &str, len: u64) -> ApiResult {
        let body = match self.audit {
            None => Body::empty(),
            Some(audit) => transfer::stream(file, FileRead::AppendOnly, len, None, audit),
        };
        attachment()
            .header(header::ACCEPT_RANGES, "none")
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CONTENT_LENGTH, len)
            .header(header::CONTENT_DISPOSITION, disposition(name))
            .body(body)
            .map_err(|e| ApiError::internal(e.to_string()))
    }

    pub(super) async fn send(
        self,
        mut file: File,
        name: &str,
        mime: &str,
        expected_revision: Option<&str>,
        expected_size: Option<u64>,
        sha256: Option<&str>,
    ) -> ApiResult {
        let Self {
            method,
            headers,
            audit,
        } = self;
        let meta = file
            .metadata()
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?;
        let size = meta.len();
        let revision = crate::ops::file_revision(&meta)?;
        let etag = format!("\"{revision}\"");
        if expected_revision.is_some_and(|expected| expected != revision)
            || expected_size.is_some_and(|expected| expected != size)
            || (headers.contains_key(header::IF_MATCH)
                && !headers
                    .get_all(header::IF_MATCH)
                    .iter()
                    .filter_map(|value| value.to_str().ok())
                    .flat_map(|value| value.split(','))
                    .map(str::trim)
                    .any(|value| value == "*" || value == etag))
        {
            return Err(ApiError {
                status: StatusCode::PRECONDITION_FAILED,
                message: "download target changed".into(),
            });
        }
        if let Some(hash) = sha256
            && (hash.len() != 64
                || !hash.bytes().all(|c| c.is_ascii_hexdigit())
                || (size == 0 && !crate::auth::sha256_hex(b"").eq_ignore_ascii_case(hash)))
        {
            return Err(ApiError {
                status: StatusCode::CONFLICT,
                message: "invalid backup checksum".into(),
            });
        }
        let mut builder = attachment()
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ETAG, &etag);
        let range = if method == Method::GET {
            selection(&headers, size, &etag)
        } else {
            Selection::Whole
        };
        let len = match range {
            Selection::Whole => size,
            Selection::Unsatisfiable => {
                return builder
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                    .header(header::CONTENT_LENGTH, 0)
                    .body(Body::empty())
                    .map_err(|e| ApiError::internal(e.to_string()));
            }
            Selection::Partial(first, last) => {
                file.seek(SeekFrom::Start(first))
                    .await
                    .map_err(|e| ApiError::internal(e.to_string()))?;
                builder = builder.status(StatusCode::PARTIAL_CONTENT).header(
                    header::CONTENT_RANGE,
                    format!("bytes {first}-{last}/{size}"),
                );
                last - first + 1
            }
        };
        builder
            .header(header::CONTENT_TYPE, mime)
            .header(header::CONTENT_LENGTH, len)
            .header(header::CONTENT_DISPOSITION, disposition(name))
            .body(match audit {
                None => Body::empty(),
                Some(audit) => transfer::stream(file, FileRead::Snapshot(meta), len, sha256, audit),
            })
            .map_err(|e| ApiError::internal(e.to_string()))
    }
}

fn attachment() -> axum::http::response::Builder {
    Response::builder()
        .header(header::CACHE_CONTROL, "private, no-store, no-transform")
        .header(header::CONTENT_ENCODING, "identity")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

fn disposition(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!(
        "attachment; filename=\"{safe}\"; filename*=UTF-8''{}",
        crate::ops::uri::component(name)
    )
}
