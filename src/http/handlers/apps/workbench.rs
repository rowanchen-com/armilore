//! Application workbench HTTP handlers (profile, raw config, tuning, log clear).

use crate::catalog::{
    instances::{logs, metrics},
    workbench,
};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

pub(super) fn routes() -> axum::Router<AppState> {
    use axum::extract::DefaultBodyLimit;
    use axum::routing::{get, post, put};
    axum::Router::new()
        .route("/apps/installed/{install_id}/logs", get(instance_logs))
        .route(
            "/apps/installed/{install_id}/usage",
            get(get_instance_usage),
        )
        .route(
            "/apps/installed/{install_id}/workbench",
            get(get_workbench_profile),
        )
        .route(
            "/apps/installed/{install_id}/workbench/config",
            put(save_workbench_config).layer(DefaultBodyLimit::max(10 * 1024 * 1024)),
        )
        .route(
            "/apps/installed/{install_id}/workbench/restore",
            post(restore_workbench_config),
        )
        .route(
            "/apps/installed/{install_id}/workbench/tune",
            put(save_workbench_tune),
        )
        .route(
            "/apps/installed/{install_id}/workbench/clear-log",
            post(clear_workbench_log).layer(Extension(false)),
        )
        .route("/apps/installed/{install_id}/slow-log", get(slow_log))
        .route(
            "/apps/installed/{install_id}/slow-log/clear",
            post(clear_workbench_log).layer(Extension(true)),
        )
}

#[derive(Deserialize)]
struct LogQuery {
    #[serde(default)]
    file: bool,
}

/// Read the installed instance directly. Viewing a log must not enqueue a lifecycle task.
async fn instance_logs(
    State(state): State<AppState>,
    Path((_entrance, install)): Path<(String, i64)>,
    Query(query): Query<LogQuery>,
    _: AdminUser,
) -> ApiResult {
    let logs = logs::runtime_logs(&state, install, query.file)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let mut response = ok_value(logs)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

async fn get_instance_usage(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let usage = metrics::usage(state, install_id)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(usage)
}

async fn get_workbench_profile(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let profile = workbench::load_profile(&state, install_id).await;
    state.db.log_operation(
        "app_config",
        "view",
        &format!("instance#{install_id}"),
        &user.username,
        &client_ip(&headers),
        if profile.is_ok() { "success" } else { "failed" },
    );
    let mut response = ok_json(profile.map_err(|e| ApiError::bad_request(e.to_string()))?)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditTarget {
    version: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveWorkbenchConfigRequest {
    target: EditTarget,
    primary: Option<String>,
    secondary: Option<String>,
    global: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveWorkbenchTuneRequest {
    target: EditTarget,
    values: BTreeMap<String, String>,
}

async fn save_configuration(
    state: AppState,
    install_id: i64,
    actor: String,
    ip: String,
    target: EditTarget,
    change: workbench::Change,
) -> ApiResult {
    super::super::finish_change(async move {
        let category = match &change {
            workbench::Change::Files { .. } => "app_config",
            workbench::Change::Tune(_) => "app_tune",
            workbench::Change::Restore { .. } => "app_restore",
        };
        let result = workbench::save_configuration(
            &state,
            install_id,
            &target.version,
            &target.revision,
            change,
        )
        .await;
        state.db.log_operation(
            category,
            "save",
            &format!("instance#{install_id}"),
            &actor,
            &ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        let reload_pending = result.map_err(|err| {
            if err.is::<workbench::RevisionConflict>() {
                ApiError {
                    status: axum::http::StatusCode::CONFLICT,
                    message: err.to_string(),
                }
            } else {
                ApiError::bad_request(format!("{err:#}"))
            }
        })?;
        ok_value(json!({ "saved": true, "reload_pending": reload_pending }))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreRequest {
    target: EditTarget,
    name: String,
    archive_revision: String,
}

async fn restore_workbench_config(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RestoreRequest>,
) -> ApiResult {
    save_configuration(
        state,
        install_id,
        user.username,
        client_ip(&headers),
        req.target,
        workbench::Change::Restore {
            name: req.name,
            archive_revision: req.archive_revision,
        },
    )
    .await
}

async fn save_workbench_config(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveWorkbenchConfigRequest>,
) -> ApiResult {
    save_configuration(
        state,
        install_id,
        user.username,
        client_ip(&headers),
        req.target,
        workbench::Change::Files {
            primary: req.primary,
            secondary: req.secondary,
            global: req.global,
        },
    )
    .await
}

async fn save_workbench_tune(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveWorkbenchTuneRequest>,
) -> ApiResult {
    save_configuration(
        state,
        install_id,
        user.username,
        client_ip(&headers),
        req.target,
        workbench::Change::Tune(req.values),
    )
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClearLogRequest {
    version: String,
}

async fn slow_log(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let log = workbench::read_slow_log(&state, install_id)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let mut response = ok_value(log)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

async fn clear_workbench_log(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    Extension(slow): Extension<bool>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ClearLogRequest>,
) -> ApiResult {
    let result = workbench::clear_log(&state, install_id, &req.version, slow).await;
    state.db.log_operation(
        "app_log",
        if slow { "clear-slow" } else { "clear" },
        &format!("instance#{install_id}"),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    result.map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "cleared": true }))
}
