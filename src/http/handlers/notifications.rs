//! Only administrators can bind external destinations or resend an event.
use crate::{
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::{AdminUser, client_ip},
    },
    notifications,
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route("/notifications/channels", get(list).post(save))
        .route("/notifications/channels/{id}", delete(remove))
        .route("/notifications/deliveries/{id}/retry", post(retry))
}

pub async fn list(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(state.db.with_conn(notifications::channels)?)
}

pub async fn save(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(input): Json<notifications::Channel>,
) -> ApiResult {
    let (id, revision) = state
        .db
        .with_conn(|c| notifications::save(c, &state.layout, &input))
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "notifications",
        "save",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"id":id,"revision":revision}))
}

#[derive(Deserialize)]
pub struct Revision {
    revision: i64,
}

pub async fn remove(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(q): Query<Revision>,
) -> ApiResult {
    state
        .db
        .with_conn(|c| notifications::remove(c, id, q.revision))
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "notifications",
        "remove",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"removed":id}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resend {
    event_id: String,
    attempts: i64,
}

pub async fn retry(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(input): Json<Resend>,
) -> ApiResult {
    notifications::redrive(&state.db, id, &input.event_id, input.attempts)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "notifications",
        "retry",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"queued":id}))
}
