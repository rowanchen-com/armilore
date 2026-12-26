//! Deep native software workbench HTTP handlers (profile, raw config, tuning, log clear).

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::native_apps;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub struct NativeQuery {
    install_id: Option<i64>,
    #[serde(default)]
    version: String,
}

#[derive(Deserialize)]
pub struct LogQuery {
    #[serde(default)]
    file: bool,
}

/// Read the installed instance directly. Viewing a log must not enqueue a lifecycle task.
pub async fn instance_logs(
    State(state): State<AppState>,
    Path((_entrance, install)): Path<(String, i64)>,
    Query(query): Query<LogQuery>,
    _: AdminUser,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
    let logs = native_apps::runtime_logs(&state, install, query.file)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let mut response = ok_value(logs)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn get_native_usage(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    Query(q): Query<NativeQuery>,
    _: AdminUser,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
    let install = q
        .install_id
        .ok_or_else(|| ApiError::bad_request("select an installed instance"))?;
    let usage = native_apps::usage(state, id, install)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(usage)
}

pub async fn get_native_profile(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    Query(q): Query<NativeQuery>,
    _: AdminUser,
) -> ApiResult {
    let profile = native_apps::load_profile(&state, q.install_id, &id, &q.version)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_json(profile)
}

#[derive(Deserialize)]
pub struct SaveNativeConfigRequest {
    install_id: Option<i64>,
    #[serde(default)]
    version: String,
    #[serde(default)]
    target: String,
    content: String,
}

pub async fn save_native_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveNativeConfigRequest>,
) -> ApiResult {
    let result = native_apps::save_raw_config(
        &state,
        req.install_id,
        &id,
        &req.version,
        &req.target,
        &req.content,
    )
    .await;
    state.db.log_operation(
        "native_config",
        "save",
        &id,
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    result.map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct SaveNativeTuneRequest {
    install_id: Option<i64>,
    #[serde(default)]
    version: String,
    values: BTreeMap<String, String>,
}

pub async fn save_native_tune(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveNativeTuneRequest>,
) -> ApiResult {
    let result =
        native_apps::save_tune(&state, req.install_id, &id, &req.version, &req.values).await;
    state.db.log_operation(
        "native_tune",
        "save",
        &id,
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    result.map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct ClearLogRequest {
    install_id: Option<i64>,
    #[serde(default)]
    version: String,
}

pub async fn clear_native_log(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ClearLogRequest>,
) -> ApiResult {
    let result = native_apps::clear_error_log(&state, req.install_id, &id, &req.version);
    state.db.log_operation(
        "native_log",
        "clear",
        &id,
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    result.map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "cleared": true }))
}
