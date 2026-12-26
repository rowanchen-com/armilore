//! Advanced file manager HTTP handlers: batch ops, search/grep, dir size, remote URL fetch,
//! recursive chmod/chown, and workspace favorites.

use crate::files_advanced;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct BatchRequest {
    action: String,
    paths: Vec<String>,
    #[serde(default)]
    target_dir: String,
}

pub async fn batch_files(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<BatchRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let act = req.action.clone();
    let count = req.paths.len();
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || {
        files_advanced::batch_operate(&st, &req.action, &req.paths, &req.target_dir)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "files",
        &format!("batch_{act}"),
        &format!("{count} items"),
        &user.username,
        &ip,
        "success",
    );
    ok_value(res)
}

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    dir: String,
    query: String,
    #[serde(default)]
    content: bool,
    #[serde(default)]
    show_hidden: bool,
    #[serde(default = "default_max")]
    max_results: usize,
}

fn default_max() -> usize {
    100
}

pub async fn search_files(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
    _: AdminUser,
) -> ApiResult {
    let res = tokio::task::spawn_blocking(move || {
        files_advanced::search_workspace(
            &state,
            &q.dir,
            &q.query,
            q.content,
            q.show_hidden,
            q.max_results,
        )
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(res)
}

#[derive(Deserialize)]
pub struct PathQuery {
    path: String,
}

pub async fn dir_size(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
    _: AdminUser,
) -> ApiResult {
    let res = tokio::task::spawn_blocking(move || files_advanced::directory_size(&state, &q.path))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(res)
}

#[derive(Deserialize)]
pub struct FetchUrlRequest {
    dir: String,
    url: String,
    #[serde(default)]
    filename: String,
}

pub async fn fetch_url(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<FetchUrlRequest>,
) -> ApiResult {
    let res = files_advanced::fetch_remote_url(&state, &req.dir, &req.url, &req.filename).await;
    state.db.log_operation(
        "files",
        "download",
        &req.url,
        &user.username,
        &client_ip(&headers),
        if res.is_ok() { "success" } else { "failed" },
    );
    let data = res.map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(data)
}

#[derive(Deserialize)]
pub struct OwnershipRequest {
    path: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    owner: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    recursive: bool,
}

pub async fn set_ownership(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<OwnershipRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = req.path.clone();
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || {
        files_advanced::apply_ownership(
            &st,
            &req.path,
            &req.mode,
            &req.owner,
            &req.group,
            req.recursive,
        )
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state
        .db
        .log_operation("files", "save", &target, &user.username, &ip, "success");
    ok_value(res)
}

pub async fn list_favorites(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items =
        files_advanced::list_favorites(&state).map_err(|e| ApiError::internal(e.to_string()))?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct FavoriteRequest {
    #[serde(default)]
    label: String,
    path: String,
}

pub async fn add_favorite(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<FavoriteRequest>,
) -> ApiResult {
    let id = files_advanced::add_favorite(&state, &req.label, &req.path)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "id": id }))
}

pub async fn delete_favorite(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    files_advanced::delete_favorite(&state, id).map_err(|e| ApiError::internal(e.to_string()))?;
    ok_value(json!({ "deleted": id }))
}
