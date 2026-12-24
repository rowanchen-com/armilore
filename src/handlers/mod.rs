pub mod apps;
pub mod files;
pub mod auth;
pub mod monitor;
pub mod ops;
pub mod websites;

use crate::auth::{AuthUser, authenticate_request};
use crate::state::AppState;
use axum::Json;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

pub type ApiResult = Result<Response, ApiError>;

pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: msg.into(),
        }
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            message: msg.into(),
        }
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: msg.into(),
        }
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: msg.into(),
        }
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(value: anyhow::Error) -> Self {
        Self::internal(value.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(json!({
                "ok": false,
                "error": self.message
            })),
        )
            .into_response()
    }
}

pub fn ok_json<T: serde::Serialize>(data: T) -> ApiResult {
    Ok((StatusCode::OK, Json(json!({ "ok": true, "data": data }))).into_response())
}

pub fn ok_value(data: Value) -> ApiResult {
    Ok((StatusCode::OK, Json(json!({ "ok": true, "data": data }))).into_response())
}

pub fn require_auth(state: &AppState, headers: &HeaderMap) -> Result<AuthUser, ApiError> {
    authenticate_request(&state.db, headers)
        .ok_or_else(|| ApiError::unauthorized("authentication required"))
}

pub fn require_admin(state: &AppState, headers: &HeaderMap) -> Result<AuthUser, ApiError> {
    let user = require_auth(state, headers)?;
    if !user.is_admin() {
        return Err(ApiError::forbidden("administrator role required"));
    }
    Ok(user)
}

pub fn client_ip(headers: &HeaderMap) -> String {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next() {
            let trimmed = first.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = real.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "127.0.0.1".to_string()
}
