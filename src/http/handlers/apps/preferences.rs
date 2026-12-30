//! Installed instance home pinning, display ordering and ignored updates.

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub(super) struct UpdatePreference {
    current: String,
    version: String,
    ignored: bool,
}

pub(super) async fn set_update_ignored(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UpdatePreference>,
) -> ApiResult {
    super::read_catalog(move || {
        if !state
            .catalog
            .set_update_ignored(install_id, &req.current, &req.version, req.ignored)?
        {
            return Err(ApiError::conflict("update selection changed"));
        }
        state.db.log_operation(
            "app",
            if req.ignored {
                "ignore_update"
            } else {
                "restore_update"
            },
            &format!("{install_id}@{}", req.version),
            &user.username,
            &client_ip(&headers),
            "success",
        );
        ok_value(json!({"saved":true}))
    })
    .await
}

#[derive(Deserialize)]
pub struct InstalledHomeRequest {
    home: bool,
}

pub async fn set_installed_home(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    _: AdminUser,
    Json(req): Json<InstalledHomeRequest>,
) -> ApiResult {
    state
        .catalog
        .set_installed_instance_home(install_id, req.home)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct InstalledOrderItem {
    install_id: i64,
    position: i64,
}

#[derive(Deserialize)]
pub struct SaveInstalledOrderRequest {
    items: Vec<InstalledOrderItem>,
}

pub async fn save_installed_order(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<SaveInstalledOrderRequest>,
) -> ApiResult {
    let pairs: Vec<(i64, i64)> = req
        .items
        .into_iter()
        .map(|i| (i.install_id, i.position))
        .collect();
    state.catalog.save_installed_order(&pairs)?;
    ok_value(json!({ "saved": true }))
}
