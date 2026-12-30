use crate::{
    docker::image_checks,
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct ReportQuery {
    known: Option<i64>,
}

fn status(state: &AppState, known: Option<i64>) -> ApiResult {
    let mut response = ok_value(image_checks::status(&state.db, known)?)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn latest(
    State(state): State<AppState>,
    _: AdminUser,
    Query(query): Query<ReportQuery>,
) -> ApiResult {
    status(&state, query.known)
}

pub async fn start(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let task = image_checks::start(&state, None)?
        .ok_or_else(|| ApiError::bad_request("unable to reserve image check"))?;
    state.db.log_operation(
        "docker",
        "image.check",
        &task.to_string(),
        &user.username,
        &client_ip(&headers),
        "started",
    );
    status(&state, None)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Schedule {
    hour: i32,
}

pub async fn configure(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(schedule): Json<Schedule>,
) -> ApiResult {
    image_checks::configure(&state.db, schedule.hour)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "docker",
        "image.schedule",
        &schedule.hour.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    status(&state, None)
}
