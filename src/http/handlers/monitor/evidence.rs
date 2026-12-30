//! Incident samples are exact readings. A separate minute chart supplies
//! context only if the archive tracks the same metric and target.
use crate::{
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::AuthUser,
    },
    state::AppState,
    telemetry::{Device, METRIC_RETENTION_SECS},
};
use axum::extract::{Path, Query, State};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct QueryPoint {
    #[serde(default)]
    recovery: bool,
}

struct Transition {
    metric: String,
    target: String,
    time: i64,
    samples: Option<String>,
}

pub async fn read(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    Query(q): Query<QueryPoint>,
    _: AuthUser,
) -> ApiResult {
    const TRANSITION: &str = "SELECT metric,target,
           CASE WHEN ?2 THEN resolved_at ELSE raised_at END,
           CASE WHEN ?2 THEN recovery_samples ELSE trigger_samples END
         FROM alert_events
         WHERE id=?1 AND (?2=0 OR (reason='recovered' AND resolved_at IS NOT NULL))";
    let event = state
        .db
        .with_conn(|c| {
            let row = c
                .query_row(TRANSITION, rusqlite::params![id, q.recovery], |r| {
                    Ok(Transition {
                        metric: r.get(0)?,
                        target: r.get(1)?,
                        time: r.get(2)?,
                        samples: r.get(3)?,
                    })
                })
                .optional()?;
            Ok(row)
        })?
        .ok_or_else(|| ApiError::not_found("alert transition not found"))?;
    let trace = event
        .samples
        .as_deref()
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut result = json!({"trace":trace,"time":event.time});
    let now = jiff::Timestamp::now().as_second().div_euclid(60) * 60;
    let earliest = now - METRIC_RETENTION_SECS;
    let minute = event.time.div_euclid(60) * 60;
    // Device history is indexed by name. Never substitute an all-host total
    // for an event on a single disk or interface.
    let device = match event.metric.as_str() {
        "cpu" | "memory" | "load1" => None,
        "disk_read" | "disk_write" | "net_in" | "net_out" if !event.target.is_empty() => {
            let kind = if event.metric.starts_with("net_") {
                "network"
            } else {
                "disk"
            };
            Some(Device {
                kind: kind.to_owned(),
                name: event.target,
            })
        }
        _ => return ok_value(result),
    };
    if (earliest..=now).contains(&minute) {
        let start = (minute - 15 * 60).max(earliest);
        let end = (minute + 16 * 60).min(now);
        result["archive"] = tokio::task::spawn_blocking(move || {
            state.telemetry.metric_window(start, end, 60, device)
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    }
    ok_value(result)
}
