//! App Store catalog: the package list, logos, and the home-screen and ordering
//! preferences.

use crate::catalog::AppPreference;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser};
use crate::state::AppState;
use axum::Json;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, Response, StatusCode, header};
use serde::Deserialize;
use serde_json::json;
use std::fs;

pub async fn list_apps(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let packages = state.catalog.list_packages()?;
    ok_json(packages)
}

/// Public, so `<img>` tags can load logos without credentials.
pub async fn app_logo(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
) -> Result<Response<Body>, ApiError> {
    let Some(path) = state.catalog.logo_path(&id) else {
        return Err(ApiError::not_found("logo not found"));
    };
    let bytes = fs::read(&path).map_err(|_| ApiError::not_found("logo unreadable"))?;
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("image/png")),
        )
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from(bytes))
        .unwrap())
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
