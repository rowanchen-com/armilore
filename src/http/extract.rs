//! Request extractors: the authenticated caller, and the client IP recorded in audit rows
//! and used by the login rate limit.
//!
//! A handler declares its policy by taking [`AuthUser`] or [`AdminUser`]. Extractors run in
//! argument order. Handlers list these after `Path`, `Query` and `WebSocketUpgrade`, whose
//! rejections have always come first, and before the body extractor, so an unauthenticated
//! client is rejected before its body is read or parsed.

use crate::auth::{Principal, authenticate_request};
use crate::http::error::ApiError;
use crate::state::AppState;
use axum::extract::FromRequestParts;
use axum::http::HeaderMap;
use axum::http::request::Parts;

/// Any caller with a valid session cookie or API token. Rejects with 401
/// `authentication required`.
pub struct AuthUser(pub Principal);

/// An administrator session or an admin-scope API token. Rejects with 401 like
/// [`AuthUser`], or with 403 `administrator role required`.
pub struct AdminUser(pub Principal);

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        authenticate(state, &parts.headers).map(Self)
    }
}

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let user = authenticate(state, &parts.headers)?;
        if !user.is_admin() {
            return Err(ApiError::forbidden("administrator role required"));
        }
        Ok(Self(user))
    }
}

fn authenticate(state: &AppState, headers: &HeaderMap) -> Result<Principal, ApiError> {
    authenticate_request(&state.db, headers)
        .ok_or_else(|| ApiError::unauthorized("authentication required"))
}

/// The first `X-Forwarded-For` hop, else `X-Real-IP`, else `127.0.0.1`. The client-IP
/// middleware has already replaced both headers with the TCP peer address.
pub fn client_ip(headers: &HeaderMap) -> String {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        let first = xff.split(',').next().unwrap_or("").trim();
        if !first.is_empty() {
            return first.to_string();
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
