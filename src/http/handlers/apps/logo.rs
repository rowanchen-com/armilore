//! Serve a logo from the same checkout used for its cache validator.
use crate::http::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, Response, StatusCode, header};
use std::fs;

#[derive(serde::Deserialize)]
pub struct LogoRequest {
    optional: Option<u8>,
}

pub async fn app_logo(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    axum::extract::Query(query): axum::extract::Query<LogoRequest>,
    headers: HeaderMap,
) -> ApiResult {
    let result = super::read_catalog(move || {
        let path = state
            .catalog
            .logo_path(&id)
            .ok_or_else(|| ApiError::not_found("logo not found"))?;
        let meta =
            fs::symlink_metadata(&path).map_err(|_| ApiError::not_found("logo unreadable"))?;
        if !meta.is_file() {
            return Err(ApiError::not_found("logo unreadable"));
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let etag = format!("W/\"{:x}-{:x}\"", meta.len(), mtime);
        let response = Response::builder()
            .header(header::ETAG, etag.as_str())
            .header(header::CACHE_CONTROL, "public, max-age=2592000");
        let cached = headers
            .get_all(header::IF_NONE_MATCH)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .any(|tag| tag == "*" || tag.trim_start_matches("W/") == etag.trim_start_matches("W/"));
        if cached {
            return Ok(response
                .status(StatusCode::NOT_MODIFIED)
                .body(Body::empty())
                .unwrap());
        }
        let bytes = crate::catalog::instances::snapshots::read_file(&path, 2 * 1024 * 1024)
            .map_err(|_| ApiError::not_found("logo unreadable"))?;
        let mime = mime_guess::from_path(&path).first_or_octet_stream();
        Ok(response
            .header(header::CONTENT_TYPE, mime.as_ref())
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            )
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .body(Body::from(bytes))
            .unwrap())
    })
    .await;
    // A previous checkout may still be painted while a sync removes an app.
    // Do not let the negative result survive into another checkout.
    match result {
        Err(err) if query.optional == Some(1) && err.status == StatusCode::NOT_FOUND => {
            Ok(Response::builder()
                .status(StatusCode::NO_CONTENT)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::empty())
                .unwrap())
        }
        response => response,
    }
}
