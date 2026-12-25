//! Panel database backups: list the snapshot files, take one now, and verify one.

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::jobs;
use crate::state::AppState;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde_json::json;
use std::fs;

/// Snapshot files in the backup directory, newest first. Other files are not listed.
pub async fn list_backups(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let mut items = Vec::new();
    if let Ok(rd) = fs::read_dir(&state.layout.backup_dir) {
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
                    "size": meta.len(),
                    "modified": modified
                }));
            }
        }
    }
    items.sort_by_key(|v| std::cmp::Reverse(v["modified"].as_i64()));
    ok_value(json!({
        "dir": state.layout.backup_dir.to_string_lossy(),
        "items": items
    }))
}

pub async fn create_backup(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let result = jobs::backup(state.clone(), 0, 0).await;
    state.db.log_operation(
        "backup",
        "create",
        result.as_deref().unwrap_or("panel"),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    ok_value(json!({ "name": result? }))
}

/// Checks the recorded checksum, SQLite integrity and the core tables.
pub async fn verify_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let copy = state.clone();
    let file = name.clone();
    let result = tokio::task::spawn_blocking(move || jobs::verify(&copy, &file))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    state.db.log_operation(
        "backup",
        "verify",
        &name,
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    ok_value(json!({ "sha256": result? }))
}
