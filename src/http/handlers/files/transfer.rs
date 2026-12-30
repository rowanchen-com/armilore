//! Binary uploads, streaming downloads and fetching remote files.

use crate::files;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use futures_util::TryStreamExt;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct DownloadQuery {
    path: String,
    revision: Option<String>,
}

/// Streams a regular workspace file as an attachment without buffering the whole file in RAM.
pub async fn download_file(
    State(state): State<AppState>,
    Query(q): Query<DownloadQuery>,
    AdminUser(user): AdminUser,
    method: axum::http::Method,
    headers: HeaderMap,
) -> ApiResult {
    let download = crate::http::download::Download::new(
        &state.db,
        "files",
        &q.path,
        user.username,
        method,
        headers,
    );
    let state_copy = state.clone();
    let path_str = q.path;
    let (resolved, name, _) =
        tokio::task::spawn_blocking(move || files::resolve_download(&state_copy, &path_str))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?
            .map_err(|e| ApiError::bad_request(e.to_string()))?;

    let file = crate::http::download::open(&resolved).await?;
    let mime = mime_guess::from_path(&resolved).first_or_octet_stream();
    download
        .send(
            file,
            &name,
            mime.as_ref(),
            q.revision.as_deref(),
            None,
            None,
        )
        .await
}

/// Single request upload. Replacement requires the inspected revision.
pub async fn upload_file(
    State(state): State<AppState>,
    Query(q): Query<files::UploadQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    body: Body,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target_label = format!("{}/{}", q.dir.trim_end_matches(['/', '\\']), q.name);
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok());
    let chunks = body.into_data_stream().map_err(anyhow::Error::new);
    let res = files::upload(&state, q, chunks, declared).await;
    let result = tokio::task::spawn_blocking(move || {
        state.db.log_operation(
            "files",
            "upload",
            &target_label,
            &user.username,
            &ip,
            if res.is_ok() { "success" } else { "failed" },
        );
        res
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(super::file_error)?;

    ok_value(result)
}

pub async fn compress(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<files::compress::Request>,
) -> ApiResult {
    enqueue(state, user, client_ip(&headers), move |state| {
        req.prepare(state)
    })
    .await
}

pub async fn fetch_info(
    AdminUser(_): AdminUser,
    Json(req): Json<files::remote::InfoRequest>,
) -> ApiResult {
    let _permit = files::FILE_PREVIEWS.try_acquire().map_err(|_| ApiError {
        status: StatusCode::TOO_MANY_REQUESTS,
        message: "file preview busy".into(),
    })?;
    let mut response = ok_value(req.inspect().await)?;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

pub async fn extract(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<files::Extraction>,
) -> ApiResult {
    super::blocking(move || {
        let task_id = req.enqueue(state, user.username, client_ip(&headers))?;
        Ok(serde_json::json!({ "task_id": task_id }))
    })
    .await
}

pub async fn fetch_url(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<files::remote::Request>,
) -> ApiResult {
    enqueue(state, user, client_ip(&headers), move |state| {
        req.prepare(state)
    })
    .await
}

async fn enqueue(
    state: AppState,
    user: crate::auth::Principal,
    ip: String,
    prepare: impl FnOnce(&AppState) -> anyhow::Result<files::OutputJob> + Send + 'static,
) -> ApiResult {
    let id = tokio::task::spawn_blocking(move || prepare(&state)?.enqueue(state, user, ip))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(super::file_error)?;
    ok_value(serde_json::json!({"task_id":id}))
}
