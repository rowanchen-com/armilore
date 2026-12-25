//! File manager endpoints. All of them are admin-only and run on the blocking thread pool;
//! a failed file operation answers 400 with its message.

use crate::files::{self, EditRequest};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct FileListQuery {
    #[serde(default)]
    path: String,
}

async fn blocking<F>(func: F) -> ApiResult
where
    F: FnOnce() -> anyhow::Result<Value> + Send + 'static,
{
    let value = tokio::task::spawn_blocking(func)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(value)
}

pub async fn list_files(
    State(state): State<AppState>,
    Query(q): Query<FileListQuery>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || files::list(&state, &q.path)).await
}

pub async fn read_file_content(
    State(state): State<AppState>,
    Query(q): Query<FileListQuery>,
    _: AdminUser,
) -> ApiResult {
    blocking(move || files::read(&state, &q.path)).await
}

pub async fn recovery(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    blocking(move || files::recovery_entries(&state)).await
}

/// Every change is audited, failed ones included.
pub async fn edit_file_entry(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<EditRequest>,
) -> ApiResult {
    blocking(move || {
        let result = files::edit(&state, &req);
        state.db.log_operation(
            "files",
            &req.action,
            &req.path,
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        result?;
        Ok(json!({ "ok": true }))
    })
    .await
}
