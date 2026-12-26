//! Installed instance home pinning, display ordering, and package preferences.

use crate::catalog::AppPreference;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::AdminUser;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::json;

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

#[derive(Deserialize)]
pub struct SavePreferenceRequest {
    package: String,
    #[serde(default)]
    home: bool,
    #[serde(default)]
    position: i64,
    #[serde(default)]
    ignored_update: String,
}

pub async fn save_preference(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<SavePreferenceRequest>,
) -> ApiResult {
    if req.package.trim().is_empty() {
        return Err(ApiError::bad_request("package id required"));
    }
    state.catalog.save_preference(&AppPreference {
        package: req.package.trim().to_string(),
        home: req.home,
        position: req.position,
        ignored_update: req.ignored_update,
    })?;
    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct OrderItem {
    package: String,
    position: i64,
}

#[derive(Deserialize)]
pub struct SaveOrderRequest {
    items: Vec<OrderItem>,
}

pub async fn save_order(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<SaveOrderRequest>,
) -> ApiResult {
    let pairs: Vec<(String, i64)> = req
        .items
        .into_iter()
        .map(|i| (i.package, i.position))
        .collect();
    state.catalog.save_order(&pairs)?;
    ok_value(json!({ "saved": true }))
}
