//! Admin-only history preview, bounded deletion and automatic retention.
use crate::{
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
    telemetry::alerts::retention::{self, BATCH, MAX_DAYS},
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct Window {
    days: i64,
}

#[derive(Deserialize)]
pub struct Policy {
    days: i64,
    previous: i64,
}

#[derive(Deserialize)]
pub struct Selection {
    cutoff: i64,
    ids: Vec<i64>,
}

fn conflict() -> ApiError {
    ApiError {
        status: StatusCode::CONFLICT,
        message: "alert history or retention policy changed, refresh and retry".into(),
    }
}

fn validate(days: i64) -> Result<(), ApiError> {
    if !(0..=MAX_DAYS).contains(&days) {
        return Err(ApiError::bad_request("invalid alert retention days"));
    }
    Ok(())
}

pub async fn preview(
    State(state): State<AppState>,
    _: AdminUser,
    Query(q): Query<Window>,
) -> ApiResult {
    validate(q.days)?;
    let before = retention::cutoff(q.days);
    let (days, (ids, more)) = state
        .db
        .with_conn(|c| Ok((retention::policy(c)?, retention::candidates(c, before)?)))?;
    ok_value(json!({"days":days,"cutoff":before,"ids":ids,"more":more}))
}

pub async fn configure(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Policy>,
) -> ApiResult {
    validate(req.days)?;
    let changed = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        if retention::policy(&tx)? != req.previous {
            return Ok(false);
        }
        tx.execute(
            "INSERT INTO settings(key,value,updated_at) VALUES('alert_retention_days',?1,unixepoch())
             ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            params![req.days.to_string()],
        )?;
        tx.commit()?;
        Ok(true)
    })?;
    if !changed {
        return Err(conflict());
    }
    state.db.log_operation(
        "monitor",
        "alert_retention",
        &format!("days={} previous={}", req.days, req.previous),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"days":req.days}))
}

pub async fn clear(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Selection>,
) -> ApiResult {
    if req.ids.is_empty()
        || req.ids.len() > BATCH
        || req.cutoff <= 0
        || req.cutoff > retention::cutoff(0)
    {
        return Err(ApiError::bad_request("invalid alert history selection"));
    }
    let deleted = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let (ids, _) = retention::candidates(&tx, req.cutoff)?;
        if ids != req.ids {
            return Ok(false);
        }
        retention::remove(&tx, &ids)?;
        tx.commit()?;
        Ok(true)
    })?;
    if !deleted {
        return Err(conflict());
    }
    let count = req.ids.len();
    state.db.log_operation(
        "monitor",
        "clear_alerts",
        &format!("through={} count={count}", req.cutoff),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"deleted":count}))
}
