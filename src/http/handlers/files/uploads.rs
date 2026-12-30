//! Authenticated, resumable file-manager uploads.
pub(crate) mod stream;
use crate::{
    auth::Principal,
    files::resumable::{self, Upload},
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    ops,
    state::AppState,
};
use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::Value;
pub async fn folders(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<crate::files::folders::Request>,
) -> ApiResult {
    super::blocking(move || {
        let result = req.prepare(&state);
        if req.creates_directories() {
            let success = result.as_ref().is_ok_and(|value| {
                value
                    .as_array()
                    .is_some_and(|rows| rows.iter().all(|row| row.get("error").is_none()))
            });
            state.db.log_operation(
                "files",
                "mkdir",
                &req.dir,
                &user.username,
                &client_ip(&headers),
                if success { "success" } else { "failed" },
            );
        }
        result
    })
    .await
}

pub async fn start(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<resumable::Start>,
) -> ApiResult {
    // Use the same lock for initial creation, its retries, and later chunks.
    let id = match headers.get("idempotency-key") {
        Some(value) => value
            .to_str()
            .ok()
            .and_then(|key| uuid::Uuid::parse_str(key).ok())
            .ok_or_else(|| ApiError::bad_request("invalid upload request ID"))?,
        None => uuid::Uuid::new_v4(),
    }
    .to_string();
    let lock = ops::lock_resource(&resumable::lock_key(&id)).await;
    super::blocking(move || {
        let _lock = lock;
        resumable::start(&state, &user, &id, req)
    })
    .await
}

async fn with_upload(
    state: AppState,
    id: String,
    user: Principal,
    run: impl FnOnce(Upload, &AppState, &Principal) -> anyhow::Result<Value> + Send + 'static,
) -> ApiResult {
    let lock = ops::lock_resource(&resumable::lock_key(&id)).await;
    tokio::task::spawn_blocking(move || {
        // Keep the lock through the actual disk operation even if the client disconnects.
        let _lock = lock;
        let upload = Upload::load(&state, &id, &user)?
            .ok_or_else(|| ApiError::not_found("upload missing or expired"))?;
        let result = run(upload, &state, &user).map_err(super::file_error)?;
        ok_value(result)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
}

#[derive(Deserialize)]
pub struct Page {
    #[serde(default)]
    pub(crate) from: u64,
    pub(crate) part: Option<u64>,
}

pub async fn status(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(page): Query<Page>,
) -> ApiResult {
    let mut response = with_upload(state, id, user, move |upload, _, _| {
        upload.status(page.from, page.part)
    })
    .await?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
pub struct Slice {
    pub(crate) offset: u64,
    pub(crate) sha256: String,
}

pub async fn append(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(slice): Query<Slice>,
    body: Body,
) -> ApiResult {
    stream::receive(id, slice, body, move |id, slice| {
        Upload::load(&state, id, &user)?
            .ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::NotFound, "upload missing or expired")
            })?
            .prepare_chunk(slice.offset, &slice.sha256)
    })
    .await
}

pub async fn discard(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
) -> ApiResult {
    with_upload(state, id, user, |upload, _, _| upload.discard()).await
}

#[derive(Deserialize)]
pub struct Destination {
    name: Option<String>,
    revision: Option<String>,
}

pub async fn finish(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(destination): Query<Destination>,
) -> ApiResult {
    let ip = client_ip(&headers);
    with_upload(state, id, user, move |mut upload, state, user| {
        if let Some(name) = destination.name {
            upload.select_destination(name, destination.revision)?;
        }
        if let Some(receipt) = upload.receipt(state)? {
            return Ok(receipt);
        }
        let result = upload.finish(state);
        state.db.log_operation(
            "files",
            "upload",
            &upload.target(),
            &user.username,
            &ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        result
    })
    .await
}
