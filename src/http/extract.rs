//! Request extractors: the authenticated caller, and the client IP recorded in audit rows
//! and used by the login rate limit.
//!
//! A handler declares its policy with a caller or token extractor. Extractors run in
//! argument order. Handlers list these after `Path`, `Query` and `WebSocketUpgrade`, whose
//! rejections have always come first, and before the body extractor, so an unauthenticated
//! client is rejected before its body is read or parsed.

use crate::auth::{Principal, authenticate_request, tokens};
use crate::http::error::ApiError;
use crate::state::AppState;
use axum::extract::FromRequestParts;
use axum::http::HeaderMap;
use axum::http::request::Parts;

/// Any caller with a valid session cookie or read/admin API token. Rejects with 401
/// `authentication required`.
pub struct AuthUser(pub Principal);

/// An administrator session or an admin-scope API token. Rejects with 401 like
/// [`AuthUser`], or with 403 `administrator role required`.
pub struct AdminUser(pub Principal);

/// Changing who can authenticate requires a signed-in administrator.
pub struct AdminSession(pub Principal);

impl FromRequestParts<AppState> for AdminSession {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let AdminUser(user) = AdminUser::from_request_parts(parts, state).await?;
        if user.id == 0 {
            return Err(ApiError::forbidden("administrator session required"));
        }
        Ok(Self(user))
    }
}

/// Prometheus scrapes require an explicitly issued, revocable metrics token.
pub struct MetricsToken;

impl FromRequestParts<AppState> for MetricsToken {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        if tokens::lookup(&state.db, &parts.headers, &["metrics"])?.is_some() {
            Ok(Self)
        } else {
            Err(ApiError::unauthorized("metrics token required"))
        }
    }
}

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
