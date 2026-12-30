//! Panel daily system logs.

use super::common::{
    default_tail, download_log, read_log_tail, tail_response, truncate_regular_file,
    validate_log_filename,
};
use crate::http::download::Download;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;

#[derive(Deserialize)]
pub struct SystemLogQuery {
    #[serde(default)]
    file: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_tail")]
    tail: usize,
    revision: Option<String>,
    current: Option<String>,
}

#[derive(Serialize)]
struct LogFileEntry {
    name: String,
    size: u64,
    modified: i64,
}

fn list_panel_log_files(dir: &Path) -> Vec<LogFileEntry> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if validate_log_filename(name).is_err() {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        files.push(LogFileEntry {
            name: name.to_string(),
            size: meta.len(),
            modified,
        });
    }
    // Newest `armilore-YYYY-MM-DD.log` files first, then other logs by mtime desc.
    files.sort_by(|a, b| {
        let a_primary = a.name.starts_with("armilore-");
        let b_primary = b.name.starts_with("armilore-");
        b_primary
            .cmp(&a_primary)
            .then_with(|| b.modified.cmp(&a.modified))
            .then_with(|| b.name.cmp(&a.name))
    });
    files
}

pub async fn get_system_logs(
    State(state): State<AppState>,
    Query(q): Query<SystemLogQuery>,
    _: AdminUser,
) -> ApiResult {
    let dir = state.layout.logs_dir();
    let pinned = (!q.file.trim().is_empty())
        .then(|| validate_log_filename(&q.file))
        .transpose()?;
    let today = crate::logging::daily_log_name();
    // A live viewer already has its file list. Refresh it on rotation,
    // disappearance, or a manual request, not on every poll.
    if let Some(revision) = q.revision.as_deref()
        && let Some(name) = pinned.or_else(|| q.current.as_deref().filter(|s| *s == today))
    {
        let tail = read_log_tail(&dir.join(name), q.tail, &q.search, Some(revision)).await?;
        if tail.as_ref().is_none_or(|page| page.revision.is_some()) {
            return tail_response(tail, json!({"file": name}));
        }
    }
    let directory = dir.to_path_buf();
    let files = tokio::task::spawn_blocking(move || list_panel_log_files(&directory))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let selected = pinned.unwrap_or_else(|| {
        files
            .iter()
            .find(|f| f.name == today)
            .or_else(|| files.first())
            .map_or(today.as_str(), |f| f.name.as_str())
    });
    let tail = read_log_tail(&dir.join(selected), q.tail, &q.search, None).await?;
    tail_response(tail, json!({"file": selected, "files": files}))
}

#[derive(Deserialize)]
pub struct SystemLogFile {
    file: String,
}

pub async fn download_system_log(
    State(state): State<AppState>,
    Query(q): Query<SystemLogFile>,
    AdminUser(user): AdminUser,
    method: Method,
    headers: HeaderMap,
) -> ApiResult {
    let name = validate_log_filename(&q.file)?;
    let download = Download::new(&state.db, "logs", name, user.username, method, headers);
    download_log(download, &state.layout.logs_dir().join(name), name).await
}

pub async fn clear_system_log(
    State(state): State<AppState>,
    Query(q): Query<SystemLogFile>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let name = validate_log_filename(&q.file)?;
    let path = state.layout.logs_dir().join(name);
    truncate_regular_file(&path).await?;
    state.db.log_operation(
        "logs",
        "clear_system",
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "cleared": true, "file": name }))
}
