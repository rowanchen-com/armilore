//! Panel database backups: list snapshots, create, verify, stream download, and delete
//! — all serialized under `ops::lock_resource("backup")` with guaranteed audit logging.

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::jobs;
use crate::state::AppState;
use axum::body::{Body, Bytes};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, Response, StatusCode, header};
use futures_util::stream;
use serde_json::json;
use std::fs;
use tokio::io::AsyncReadExt;

/// Snapshot files in the backup directory, newest first. Other files are not listed.
pub async fn list_backups(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let mut items = Vec::new();
    let registered = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT name FROM backup_artifacts")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()?)
    })?;
    {
        let rd = fs::read_dir(&state.layout.backup_dir)
            .map_err(|err| ApiError::internal(err.to_string()))?;
        for entry in rd.flatten() {
            if let Ok(meta) = entry.metadata() {
                if !meta.is_file() || !jobs::valid_name(&entry.file_name().to_string_lossy()) {
                    continue;
                }
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                items.push(json!({
                    "name": entry.file_name().to_string_lossy(),
                    "registered": registered.contains(entry.file_name().to_string_lossy().as_ref()),
                    "size": meta.len(),
                    "modified": modified
                }));
            }
        }
    }
    items.sort_by_key(|v| std::cmp::Reverse(v["modified"].as_i64()));
    ok_value(json!({
        "dir": state.layout.backup_dir.to_string_lossy(),
        "root": state.layout.root.to_string_lossy(),
        "offline_restore": state.full_host_access,
        "items": items
    }))
}

pub async fn create_backup(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let state_for_job = state.clone();
    let name = crate::ops::run_audited(
        &state.db,
        "backup",
        "backup",
        "create",
        "panel",
        &user.username,
        &ip,
        || async move { jobs::backup(state_for_job, 0, 0).await },
    )
    .await?;
    ok_value(json!({ "name": name }))
}

/// Checks the recorded checksum, SQLite integrity and the core tables.
pub async fn verify_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let copy = state.clone();
    let file = name.clone();
    let sha256 = crate::ops::run_audited(
        &state.db,
        "backup",
        "backup",
        "verify",
        &name,
        &user.username,
        &ip,
        || async move {
            tokio::task::spawn_blocking(move || jobs::verify(&copy, &file))
                .await
                .map_err(|e| anyhow::anyhow!(e.to_string()))?
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "sha256": sha256 }))
}

/// Streams a panel SQLite snapshot file for off-box archival.
pub async fn download_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> Result<Response<Body>, ApiError> {
    if !jobs::valid_name(&name) {
        return Err(ApiError::bad_request("invalid backup filename"));
    }
    let path = state.layout.backup_dir.join(&name);
    let meta = tokio::fs::symlink_metadata(&path)
        .await
        .map_err(|_| ApiError::not_found("backup not found"))?;
    if !meta.is_file() {
        return Err(ApiError::bad_request("backup is not a regular file"));
    }

    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;

    state.db.log_operation(
        "backup",
        "download",
        &name,
        &user.username,
        &client_ip(&headers),
        "success",
    );

    let chunk_stream = stream::try_unfold(file, |mut f| async move {
        let mut buf = vec![0u8; 64 * 1024];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            Ok::<_, std::io::Error>(None)
        } else {
            buf.truncate(n);
            Ok(Some((Bytes::from(buf), f)))
        }
    });

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/vnd.sqlite3")
        .header(header::CONTENT_LENGTH, meta.len())
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}\""),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "private, no-store")
        .body(Body::from_stream(chunk_stream))
        .unwrap())
}

/// Removes a panel backup snapshot file and its registered checksum record.
pub async fn delete_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    if !jobs::valid_name(&name) {
        return Err(ApiError::bad_request("invalid backup filename"));
    }
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "backup",
        "backup",
        "delete",
        &name,
        &user.username,
        &ip,
        || async { jobs::delete_snapshot(&state, &name) },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "deleted": name }))
}
