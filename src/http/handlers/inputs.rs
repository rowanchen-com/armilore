//! Staging transport only. The caller-specific plan and finish routes decide
//! which operation can consume a session. No path is supplied by the browser.
use super::files::{
    blocking,
    uploads::{Page, Slice, stream},
};
use crate::{
    auth::Principal,
    files::resumable::{self, PrivateUpload},
    http::{
        error::{ApiError, ApiResult},
        extract::AdminUser,
    },
    ops,
    state::AppState,
    tasks::{Accepted, UploadReceipt},
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
};
use serde_json::{Value, json};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::get;

    axum::Router::new().route("/uploads/{id}", get(status).post(append).delete(discard))
}

#[derive(serde::Deserialize)]
pub struct PlanQuery {
    pub(super) previous: Option<String>,
}

pub(super) async fn accepted(
    state: &AppState,
    receipt: &UploadReceipt,
) -> Result<Option<Accepted>, ApiError> {
    let db = state.db.clone();
    let receipt = receipt.clone();
    Ok(tokio::task::spawn_blocking(move || receipt.latest(&db))
        .await
        .map_err(anyhow::Error::from)??)
}

pub(super) fn plan(
    state: &AppState,
    user: &Principal,
    binding: &str,
    mut value: Value,
) -> anyhow::Result<Value> {
    value["pending"] = json!(PrivateUpload::pending(state, user, binding)?);
    value["upload_binding"] = json!(binding);
    value["chunk_size"] = json!(resumable::CHUNK_BYTES);
    Ok(value)
}

pub(super) async fn begin(
    state: AppState,
    user: Principal,
    binding: String,
    name: String,
    size: u64,
) -> ApiResult {
    let lock = ops::lock_resource(&format!("private-upload:{binding}")).await;
    blocking(move || {
        let _lock = lock;
        PrivateUpload::begin(&state, &user, binding, name, size)
    })
    .await
}

pub(super) fn load(state: &AppState, user: &Principal, id: &str) -> anyhow::Result<PrivateUpload> {
    Ok(PrivateUpload::load(state, user, id)?.ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "upload missing or expired")
    })?)
}

async fn with_private(
    state: AppState,
    user: Principal,
    id: String,
    run: impl FnOnce(PrivateUpload) -> anyhow::Result<Value> + Send + 'static,
) -> ApiResult {
    let lock = ops::lock_resource(&resumable::lock_key(&id)).await;
    blocking(move || {
        let _lock = lock;
        run(load(&state, &user, &id)?)
    })
    .await
}

pub async fn status(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(page): Query<Page>,
) -> ApiResult {
    with_private(state, user, id, move |upload| {
        upload.status(page.from, page.part)
    })
    .await
}

pub async fn append(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(slice): Query<Slice>,
    body: Body,
) -> ApiResult {
    stream::receive(id, slice, body, move |id, slice| {
        load(&state, &user, id)?.prepare_chunk(slice.offset, &slice.sha256)
    })
    .await
}

pub async fn discard(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
) -> ApiResult {
    with_private(state, user, id, PrivateUpload::discard).await
}
