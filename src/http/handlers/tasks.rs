//! Panel task history, status, cancellation and replay.

use super::apps;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, post};

    axum::Router::new()
        .route("/tasks", get(list_tasks))
        .route("/tasks/{id}", get(get_task))
        .route("/tasks/{id}/cancel", post(cancel_task))
        .route("/tasks/{id}/retry", post(retry_task))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum TaskView {
    #[default]
    List,
    Count,
    Summary,
    History,
    Actions,
}

#[derive(Deserialize)]
pub struct TaskQuery {
    #[serde(default)]
    view: TaskView,
    status: Option<String>,
    search: Option<String>,
    actions: Option<String>,
    watch: Option<String>,
    before_id: Option<i64>,
    before_time: Option<i64>,
    page_size: Option<i64>,
}

// Only surface an explicit progress line from the runner. Commands without one
// keep an indeterminate status instead of showing an invented percentage.
fn reported_progress(output: &str) -> Option<u8> {
    output.lines().rev().find_map(|line| {
        line.strip_prefix("[progress] ")?
            .trim()
            .parse::<u8>()
            .ok()
            .filter(|percent| *percent <= 100)
    })
}

/// Task output can contain host paths and command output, so only administrators (a session
/// or an admin-scope token) may read it. The dashboard shows viewers a small summary without
/// output instead.
pub async fn list_tasks(
    State(state): State<AppState>,
    _: AdminUser,
    Query(query): Query<TaskQuery>,
) -> ApiResult {
    if matches!(query.view, TaskView::Count) {
        let count = state.db.with_conn(crate::tasks::running_count)?;
        return ok_value(json!({ "running": count }));
    }
    if matches!(query.view, TaskView::Actions) {
        let actions = state.db.with_conn(|c| {
            let mut stmt = c.prepare("SELECT DISTINCT action FROM tasks")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })?;
        return ok_json(actions);
    }
    let search = query.search.as_deref().unwrap_or("").trim();
    let actions = query.actions.as_deref().unwrap_or("[]");
    if serde_json::from_str::<Vec<String>>(actions).is_err() {
        return Err(ApiError::bad_request("invalid task actions"));
    }
    let summary = matches!(query.view, TaskView::Summary);
    let history = matches!(query.view, TaskView::History);
    let compact = summary || history;
    // A watcher needs exactly the tasks it last saw plus any new running
    // tasks, even when many other jobs finished between polls.
    let watch = query.watch.as_deref();
    if let Some(ids) = watch
        && (!summary
            || !serde_json::from_str::<Vec<i64>>(ids).is_ok_and(|ids| ids.iter().all(|id| *id > 0)))
    {
        return Err(ApiError::bad_request("invalid task watch list"));
    }
    let status = query.status.as_deref().unwrap_or("");
    let before = query.before_id.unwrap_or_default();
    let time = query.before_time.unwrap_or_default();
    if (!history && (!status.is_empty() || !search.is_empty() || before != 0 || time != 0))
        || before < 0
        || time < 0
        || query.before_id.is_some() != query.before_time.is_some()
    {
        return Err(ApiError::bad_request("invalid task history filter"));
    }
    // Without search text, an explicit list of actions is an exact filter.
    // With search text, it also covers matches against translated action names.
    // Bound finished history independently. A long-running task must stay visible
    // even if many short operations completed after it started.
    let limit = if summary {
        20
    } else if history {
        query.page_size.unwrap_or(100).clamp(1, 100) + 1
    } else {
        100
    };
    let tasks = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "WITH candidates AS NOT MATERIALIZED (
                 SELECT id,status,finished_at FROM tasks
                 WHERE (?6='' AND json_array_length(?7)=0)
                   OR (?6<>'' AND instr(lower('#'||id||' '||package||' '||target||' '||action),lower(?6))>0)
                   OR action IN (SELECT value FROM json_each(?7))
             ), recent AS (
                 SELECT id FROM candidates WHERE ?8 IS NULL AND status<>'running'
                   AND (?3='' OR status=?3)
                   AND (?4=0 OR (COALESCE(finished_at,0),id)<(?5,?4))
                 ORDER BY finished_at DESC, id DESC LIMIT ?2
             )
             SELECT t.id,t.package,t.action,t.target,t.status,
                CASE WHEN NOT ?1 THEN t.output WHEN t.status='running' THEN substr(t.output,-4096) ELSE '' END,
                t.created_at,t.finished_at,
                COALESCE(p.recoverable=1 AND p.retried_by=0 AND p.retry_count<p.max_retries
                 AND t.status IN ('failed','interrupted','cancelled') AND json_valid(p.payload_json)
                 AND json_extract(CASE WHEN json_valid(p.payload_json) THEN p.payload_json ELSE NULL END,'$.instance') IS NOT NULL,0),
                COALESCE(p.retry_count,0),COALESCE(p.max_retries,0),COALESCE(p.retried_by,0)
             FROM tasks t LEFT JOIN task_checkpoints p ON p.task_id=t.id
             WHERE t.id IN (SELECT id FROM candidates WHERE status='running' AND ?4=0 AND (?3='' OR ?3='running')
                            UNION ALL SELECT id FROM recent
                            UNION ALL SELECT id FROM candidates
                              WHERE status<>'running' AND id IN (SELECT value FROM json_each(?8)))
             ORDER BY (t.status='running') DESC, t.finished_at DESC, t.id DESC",
        )?;
        let server_time = jiff::Timestamp::now().as_second();
        let rows = stmt.query_map(rusqlite::params![compact, limit, status, before, time, search, actions, watch], |r| {
            let id = r.get::<_, i64>(0)?;
            let (cancellable, cancelling) = crate::tasks::flags(id);
            let output: String = r.get(5)?;
            let mut row = json!({
                "id": id, "cancellable":cancellable, "cancelling":cancelling,
                "retryable":r.get::<_,bool>(8)?, "retry_count":r.get::<_,i64>(9)?,
                "max_retries":r.get::<_,i64>(10)?, "retried_by":r.get::<_,i64>(11)?,
                "package": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "target": r.get::<_, String>(3)?,
                "status": r.get::<_, String>(4)?,
                "created_at": r.get::<_, i64>(6)?,
                "finished_at": r.get::<_, Option<i64>>(7)?
            });
            if compact {
                row["server_time"] = server_time.into();
                row["progress"] = json!(reported_progress(&output));
            } else {
                row["output"] = output.into();
            }
            Ok(row)
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(tasks)
}

#[derive(Deserialize)]
pub struct TaskOutputQuery {
    #[serde(default)]
    full: bool,
}

/// Keep enough lines for a live viewer to follow a task without silently losing its recent context.
fn tail_lines(output: &str, keep: usize) -> Option<String> {
    let line_count = output.lines().count();
    if line_count <= keep {
        return None;
    }
    let mut skip = line_count - keep;
    let mut start = 0;
    for (index, _) in output.match_indices('\n') {
        if skip == 0 {
            break;
        }
        skip -= 1;
        start = index + 1;
    }
    Some(output[start..].to_string())
}

/// Live polls return the recent tail. Administrators can request the retained log once a task finishes.
pub async fn get_task(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AuthUser(user): AuthUser,
    Query(query): Query<TaskOutputQuery>,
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
        let mut stmt = c.prepare(
            "SELECT id, status, output, package, action, created_at, finished_at,
                (SELECT record_id FROM backup_task_records WHERE task_id=tasks.id), target, a.install_id, a.revision
                FROM tasks LEFT JOIN task_archives a ON a.task_id=tasks.id WHERE tasks.id = ?1",
        )?;
        let mut rows = stmt.query([id])?;
        if let Some(row) = rows.next()? {
            let output: String = row.get(2)?;
            let package: String = row.get(3)?;
            let action: String = row.get(4)?;
            let status: String = row.get(1)?;
            let target: String = row.get(8)?;
            let release = if package.is_empty() && action == "project.release" {
                crate::host::daemons::release::report(&target, &status, &output).map(|report| json!(report))
            } else {
                None
            };
            let batch = ((package == "docker"
                || (package.starts_with("node:") && package.ends_with(":docker")))
                && (action.starts_with("batch.") || action.starts_with("compose.service.")))
            .then(|| crate::docker::batch_results(&output,&status));
            let maintenance = (action.starts_with("sql.") && output.starts_with("[maintenance start] "))
                .then(|| crate::tasks::maintenance::report(&output, &status))
                .filter(|items| !items.is_empty())
                .map(|items| json!(items));
            let recovery = crate::catalog::runner::reported_recovery(&action, &output, &status);
            let progress = if recovery.is_none() { reported_progress(&output) } else { None };
            let (cancellable, cancelling) = crate::tasks::flags(id);
            let created: i64 = row.get(5)?;
            let finished: Option<i64> = row.get(6)?;
            let (tail, truncated) = if status == "running" {
                match tail_lines(&output, 500) {
                    Some(tail) => (tail, true),
                    None => (output, false),
                }
            } else if query.full || output.len() <= 32 * 1024 {
                (output, false)
            } else {
                let mut start = output.len() - 32 * 1024;
                while !output.is_char_boundary(start) {
                    start += 1;
                }
                (output[start..].to_string(), true)
            };
            Ok(Some(json!({
                "id": row.get::<_, i64>(0)?,
                "status": status,
                "created_at": created,
                "finished_at": finished,
                "server_time": jiff::Timestamp::now().as_second(),
                "action":action,
                "local_docker":package == "docker",
                "target": target,
                "release": release,
                "remote_batch": crate::docker::replacement_batch(&action) || (package.starts_with("node:") && action.starts_with("batch.")),
                "website_batch": action=="website.batch",
                "backup_record": row.get::<_,Option<i64>>(7)?,
                "native_archive":row.get::<_,Option<i64>>(9)?.zip(row.get::<_,Option<String>>(10)?)
                    .map(|(instance,revision)| json!({"instance":instance,"revision":revision})),
                "backup_set": match action.as_str(){
                    "website.backup"=>Some("website"),
                    "database.backup"=>Some("database"),
                    _=>None,
                },
                "truncated":truncated,
                "cancellable":cancellable,"cancelling":cancelling,
                "output": tail,
                "batch":batch,
                "maintenance": maintenance,
                "progress":progress,
                "recovery":recovery,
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

pub async fn cancel_task(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::tasks::request_cancel(id, &user.username)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    // An acknowledged stop must also survive a crash before the writer exits.
    state.db.with_conn(|c| {
        c.execute(
            "DELETE FROM task_checkpoints WHERE task_id=?1 AND EXISTS(
            SELECT 1 FROM tasks WHERE id=?1 AND action='files.download')",
            [id],
        )?;
        Ok(())
    })?;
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
    let plan = crate::tasks::replay(&state.db, id).map_err(|_| {
        ApiError::bad_request("retry unavailable, already queued, or retry limit reached")
    })?;
    let req = apps::OperateAppRequest::from_replay(id, &plan)?;
    let (new_id, _) = apps::enqueue_instance(
        state,
        Some(plan.package),
        plan.instance,
        user.username,
        client_ip(&headers),
        req,
    )
    .await?;
    ok_value(json!({ "retried_from": id, "id": new_id, "status": "running" }))
}
