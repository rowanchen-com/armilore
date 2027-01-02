//! Schedule routes and lifecycle operations. The scheduler lives in [`crate::schedules`].

mod backup_results;
mod editor;
mod history;
mod inventory;
mod library;

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::schedules;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use backup_results::report;
use editor::{create_schedule, requests};
use history::{history as list_history, preview};
use inventory::list_schedules;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post, put};

    axum::Router::new()
        .route(
            "/schedules/library",
            get(library::list).post(library::change),
        )
        .route("/tasks/{id}/backup-results", get(report))
        .route("/schedules", get(list_schedules).post(create_schedule))
        .route("/schedules/preview", post(preview))
        .route("/schedules/{id}/history", get(list_history))
        .route("/schedules/{id}/requests", get(requests))
        .route("/schedules/{id}/script", get(editor::script))
        .route("/schedules/{id}/pause", put(pause_schedule))
        .route("/schedules/{id}", delete(delete_schedule))
        .route("/schedules/{id}/run", post(run_schedule))
}

fn ensure_idle(c: &rusqlite::Connection, id: i64) -> anyhow::Result<()> {
    let running: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM schedule_runs r JOIN tasks t ON t.id=r.task_id
         WHERE r.schedule_id=?1 AND t.status='running')",
        [id],
        |r| r.get(0),
    )?;
    anyhow::ensure!(
        !running,
        "a run is active, wait for completion before editing or deleting"
    );
    Ok(())
}

#[derive(Deserialize)]
pub struct Revision {
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunRequest {
    revision: i64,
    retry: Option<schedules::BackupRetry>,
}

/// Pausing a broken policy must work even when its storage or host is no longer available.
pub async fn pause_schedule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Revision>,
) -> ApiResult {
    let _lock = crate::ops::lock_resource("schedules").await;
    let changed = state.db.with_conn(|c| {
        Ok(c.execute(
            "UPDATE schedules SET enabled=0 WHERE id=?1 AND revision=?2 AND enabled=1",
            params![id, req.revision],
        )?)
    })?;
    if changed == 0 {
        return Err(ApiError::bad_request(
            "schedule changed, refresh before pausing",
        ));
    }
    state.db.log_operation(
        "schedule",
        "pause",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"paused":id}))
}

pub async fn run_schedule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RunRequest>,
) -> ApiResult {
    let task = schedules::run_now(&state, id, req.revision, req.retry)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "schedule",
        "run",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "started",
    );
    ok_value(json!({ "id": task }))
}

pub async fn delete_schedule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(req): Query<Revision>,
) -> ApiResult {
    let _lock = crate::ops::lock_resource("schedules").await;
    state
        .db
        .with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            ensure_idle(&tx, id)?;
            anyhow::ensure!(
                !tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM notification_deliveries
                WHERE schedule_id=?1 AND state='sending')",
                    [id],
                    |r| r.get::<_, bool>(0)
                )?,
                "notification delivery in progress"
            );
            let changed = tx.execute(
                "DELETE FROM schedules WHERE id=?1 AND revision=?2",
                params![id, req.revision],
            )?;
            anyhow::ensure!(
                changed == 1,
                "schedule changed or was removed, refresh before deleting"
            );
            tx.execute("DELETE FROM schedule_runs WHERE schedule_id=?1", [id])?;
            tx.commit()?;
            Ok(())
        })
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "schedule",
        "delete",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
