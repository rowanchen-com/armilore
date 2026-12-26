//! Panel tasks: the task list, a lightweight status poll, and starting a catalog action.

use super::apps;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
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
            "SELECT t.id,t.package,t.action,t.target,t.status,t.output,t.created_at,t.finished_at,
                COALESCE(p.recoverable=1 AND p.retried_by=0 AND p.retry_count<p.max_retries
                 AND t.status IN ('failed','interrupted','cancelled') AND json_valid(p.payload_json)
                 AND json_extract(CASE WHEN json_valid(p.payload_json) THEN p.payload_json ELSE NULL END,'$.instance') IS NOT NULL,0),
                COALESCE(p.retry_count,0),COALESCE(p.max_retries,0),COALESCE(p.retried_by,0)
             FROM tasks t LEFT JOIN task_checkpoints p ON p.task_id=t.id
             ORDER BY t.id DESC LIMIT 100",
        )?;
        let rows = stmt.query_map([], |r| {
            let id = r.get::<_, i64>(0)?;
            let (cancellable, cancelling) = crate::task_recovery::flags(id);
            Ok(json!({
                "id": id, "cancellable":cancellable, "cancelling":cancelling,
                "retryable":r.get::<_,bool>(8)?, "retry_count":r.get::<_,i64>(9)?,
                "max_retries":r.get::<_,i64>(10)?, "retried_by":r.get::<_,i64>(11)?,
                "package": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "target": r.get::<_, String>(3)?,
                "status": r.get::<_, String>(4)?,
                "output": r.get::<_, String>(5)?,
                "created_at": r.get::<_, i64>(6)?,
                "finished_at": r.get::<_, Option<i64>>(7)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(tasks)
}

/// Status and bounded output tail for the App Store live action poller.
pub async fn get_task(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    if !user.is_admin() {
        if user.role != "operator" {
            return Err(ApiError::forbidden("administrator role required"));
        }
        let status = state
            .db
            .with_conn(|c| {
                use rusqlite::OptionalExtension;
                Ok(c.query_row(
                    "SELECT t.status FROM tasks t JOIN task_owners o ON t.id=o.task_id
                JOIN app_grants g ON g.member_id=o.member_id AND g.install_id=o.install_id
                WHERE t.id=?1 AND o.member_id=?2",
                    rusqlite::params![id, user.id],
                    |r| r.get::<_, String>(0),
                )
                .optional()?)
            })?
            .ok_or_else(|| ApiError::not_found("task not found"))?;
        return ok_value(json!({"id":id,"status":status,"output":""}));
    }
    let task = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, status, output FROM tasks WHERE id = ?1")?;
        let mut rows = stmt.query([id])?;
        if let Some(row) = rows.next()? {
            let output: String = row.get(2)?;
            let tail = if output.len() > 32 * 1024 {
                let mut start = output.len() - 32 * 1024;
                while !output.is_char_boundary(start) {
                    start += 1;
                }
                output[start..].to_string()
            } else {
                output
            };
            Ok(Some(json!({
                "id": row.get::<_, i64>(0)?,
                "status": row.get::<_, String>(1)?,
                "output": tail,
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
    deployment: Option<String>,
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

    if action_id == "install" {
        return apps::install_app(
            State(state),
            Path((String::new(), package_id)),
            AdminUser(user),
            headers,
            Json(apps::InstallAppRequest::from_task(
                req.target,
                req.deployment,
                req.params,
            )),
        )
        .await;
    }
    let target = req.target.trim();
    let iid = state
        .catalog
        .instance_id(&package_id, (!target.is_empty()).then_some(target))
        .map_err(|e| ApiError::bad_request(e.to_string()))?
        .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
    if let Some(deployment) = req.deployment.as_deref().filter(|s| !s.is_empty()) {
        let cfg = state
            .catalog
            .load_installed_config(iid)?
            .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
        if cfg.deployment != deployment {
            return Err(ApiError::bad_request(
                "deployment does not match the selected instance",
            ));
        }
    }
    let id = apps::enqueue_instance(
        state,
        &package_id,
        Some(iid),
        user.username,
        client_ip(&headers),
        apps::OperateAppRequest::new(action_id, req.params),
    )?;
    ok_value(json!({"id":id,"status":"running"}))
}

pub async fn cancel_task(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::task_recovery::request_cancel(id, &user.username)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "task",
        "request_cancel",
        &format!("task#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id, "status": "cancelling" }))
}

pub async fn retry_task(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let plan = crate::task_recovery::replay(&state.db, id).map_err(|_| {
        ApiError::bad_request("retry unavailable, already queued, or retry limit reached")
    })?;
    let req = apps::OperateAppRequest::from_replay(id, &plan)?;
    let new_id = apps::enqueue_instance(
        state,
        &plan.package,
        Some(plan.instance),
        user.username,
        client_ip(&headers),
        req,
    )?;
    ok_value(json!({ "retried_from": id, "id": new_id, "status": "running" }))
}
