//! Panel tasks: the task list, a lightweight status poll, and starting a catalog action.

use crate::catalog::actions::prepare_action;
use crate::catalog::runner::{self, Run};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

/// Task output can contain host paths and command output, so only administrators (a session
/// or an admin-scope token) may read it. The dashboard shows viewers a small summary without
/// output instead.
pub async fn list_tasks(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let tasks = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, package, action, target, status, output, created_at, finished_at
             FROM tasks ORDER BY id DESC LIMIT 100",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "package": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "target": r.get::<_, String>(3)?,
                "status": r.get::<_, String>(4)?,
                "output": r.get::<_, String>(5)?,
                "created_at": r.get::<_, i64>(6)?,
                "finished_at": r.get::<_, Option<i64>>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(tasks)
}

/// Status only, for the App Store action poller: polling does not transfer up to 512 KiB of
/// output per request. Full output stays available from `GET /tasks`.
pub async fn get_task(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let task = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, status FROM tasks WHERE id = ?1")?;
        let mut rows = stmt.query([id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(json!({
                "id": row.get::<_, i64>(0)?,
                "status": row.get::<_, String>(1)?,
            })))
        } else {
            Ok(None)
        }
    })?;
    match task {
        Some(task) => ok_value(task),
        None => Err(ApiError::not_found("task not found")),
    }
}

#[derive(Deserialize)]
pub struct RunTaskRequest {
    #[serde(default)]
    package: String,
    action: String,
    #[serde(default)]
    target: String,
    #[serde(default)]
    params: BTreeMap<String, String>,
}

/// Starts an action the package's manifest declares, with validated parameters, and returns
/// the task id at once. One task per package runs at a time.
pub async fn run_task(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RunTaskRequest>,
) -> ApiResult {
    let action_id = req.action.trim().to_string();
    if action_id.is_empty() {
        return Err(ApiError::bad_request("action is required"));
    }
    let package_id = req.package.trim().to_string();
    if package_id.is_empty() {
        return Err(ApiError::bad_request("package is required"));
    }

    // Resolve the action from the manifest instead of trusting arbitrary package and action
    // strings. This also keeps the script path inside the catalog.
    let package = state
        .catalog
        .list_packages()?
        .into_iter()
        .find(|item| item.id == package_id)
        .ok_or_else(|| ApiError::bad_request(format!("unknown package: {package_id}")))?;
    let action = package
        .actions
        .iter()
        .find(|item| item.id == action_id)
        .cloned()
        .ok_or_else(|| {
            ApiError::bad_request(format!("unsupported action '{action_id}' for {package_id}"))
        })?;
    let prepared = prepare_action(&package, &action, &req.params)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    runner::app_paths(&state, &package).map_err(ApiError::bad_request)?;

    let target = req.target.trim().to_string();
    let Some(task_id) = runner::queue(&state.db, &package.id, &action.id, &target)? else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    let actor = user.username;
    let ip = client_ip(&headers);
    state
        .db
        .log_operation("task", &action.id, &package.id, &actor, &ip, "started");
    runner::spawn(
        state,
        Run {
            task_id,
            package,
            action,
            prepared,
            target,
            actor,
            ip,
        },
    );

    ok_value(json!({ "id": task_id, "status": "running" }))
}
