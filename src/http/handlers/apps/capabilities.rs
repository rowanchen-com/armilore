//! Administrative workbench APIs. Writes that change an image or modules use
//! the same queue, actor attribution and installed runner as lifecycle actions.
use super::{OperateAppRequest, enqueue_instance};
use crate::{
    catalog::workbench::{self, Feature, HttpsGuard},
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::{HeaderMap, header},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/apps/installed/{install_id}/status-metrics",
            get(read).layer(Extension(Feature::Metrics)),
        )
        .route(
            "/apps/installed/{install_id}/modules",
            get(read).post(modules).layer(Extension(Feature::Modules)),
        )
        .route(
            "/apps/installed/{install_id}/https-guard",
            get(read).put(guard).layer(Extension(Feature::Guard)),
        )
        .route(
            "/apps/installed/{install_id}/fpm-status",
            get(read).layer(Extension(Feature::FpmStatus)),
        )
        .route(
            "/apps/installed/{install_id}/extensions",
            get(read).layer(Extension(Feature::Extensions)),
        )
        .route(
            "/apps/installed/{install_id}/extensions/install",
            post(extension).layer(Extension("extension-install")),
        )
        .route(
            "/apps/installed/{install_id}/extensions/uninstall",
            post(extension).layer(Extension("extension-uninstall")),
        )
        .route(
            "/apps/installed/{install_id}/extensions/apply",
            post(apply_preset),
        )
}

type Instance = Path<(String, i64)>;

async fn read(
    State(state): State<AppState>,
    Path((_, id)): Instance,
    _: AdminUser,
    Extension(feature): Extension<Feature>,
) -> ApiResult {
    let value = workbench::query_feature(&state, id, feature)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let mut response = ok_value(value)?;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Modules {
    modules: Vec<String>,
}

async fn modules(
    State(state): State<AppState>,
    Path((_, id)): Instance,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(input): Json<Modules>,
) -> ApiResult {
    if input
        .modules
        .iter()
        .any(|v| v.is_empty() || v.contains(','))
    {
        return Err(ApiError::bad_request("expected individual module names"));
    }
    let req = OperateAppRequest::new(
        "modules-apply".into(),
        BTreeMap::from([("modules".into(), input.modules.join(","))]),
    );
    let (task_id, _) =
        enqueue_instance(state, None, id, user.username, client_ip(&headers), req).await?;
    ok_value(json!({"task_id":task_id}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApplyPreset {
    preset: String,
}

async fn apply_preset(
    State(state): State<AppState>,
    Path((_, id)): Instance,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(input): Json<ApplyPreset>,
) -> ApiResult {
    let req = OperateAppRequest::new(
        "extensions-apply".into(),
        BTreeMap::from([("preset".into(), input.preset)]),
    );
    let (task_id, _) =
        enqueue_instance(state, None, id, user.username, client_ip(&headers), req).await?;
    ok_value(json!({"task_id":task_id}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExtensionRequest {
    extension: String,
}

async fn extension(
    State(state): State<AppState>,
    Path((_, id)): Instance,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Extension(action): Extension<&'static str>,
    Json(input): Json<ExtensionRequest>,
) -> ApiResult {
    let req = OperateAppRequest::new(
        action.into(),
        BTreeMap::from([("extension".into(), input.extension)]),
    );
    let (task_id, _) =
        enqueue_instance(state, None, id, user.username, client_ip(&headers), req).await?;
    ok_value(json!({"task_id":task_id}))
}

async fn guard(
    State(state): State<AppState>,
    Path((_, id)): Instance,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(input): Json<HttpsGuard>,
) -> ApiResult {
    super::super::finish_change(async move {
        let result = workbench::set_guard(&state, id, input).await;
        state.db.log_operation(
            "app",
            "https-guard-set",
            &format!("instance#{id}"),
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        ok_json(result.map_err(|e| ApiError::bad_request(e.to_string()))?)
    })
    .await
}
