//! The log list and deletion always use the same status, text and action filters.
use super::common::{default_page, default_page_size};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

// Retain task metadata until its notification has reached a terminal state.
const CLEARABLE: &str = "status<>'running' AND NOT EXISTS(
    SELECT 1 FROM notification_deliveries d WHERE d.task_id=tasks.id AND d.state IN ('queued','sending'))";
const FILTER: &str = "id<=?1 AND (?2='' OR status=?2)
  AND (?3='' OR instr(lower('#'||id||' '||package||' '||target||' '||action),lower(?3))>0
  OR action IN (SELECT value FROM json_each(?4)))";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskLogsQuery {
    #[serde(default)]
    status: String,
    #[serde(default)]
    search: String,
    actions: Option<String>,
    #[serde(default = "default_page")]
    page: i64,
    #[serde(default = "default_page_size")]
    page_size: i64,
    through: Option<i64>,
    expected_count: Option<i64>,
}

impl TaskLogsQuery {
    fn actions(&self) -> Result<&str, ApiError> {
        let names = self.actions.as_deref().unwrap_or("[]");
        if !matches!(
            self.status.as_str(),
            "" | "running" | "success" | "failed" | "partial" | "cancelled" | "interrupted"
        ) || self.search.len() > 1024
            || serde_json::from_str::<Vec<String>>(names).is_err()
            || self.through.is_some_and(|n| n < 0)
        {
            return Err(ApiError::bad_request("invalid task log selection"));
        }
        Ok(names)
    }
}

pub async fn list_task_logs(
    State(state): State<AppState>,
    Query(q): Query<TaskLogsQuery>,
    _: AdminUser,
) -> ApiResult {
    let actions = q.actions()?;
    let page = q.page.max(1);
    let size = q.page_size.clamp(10, 200);
    let offset = (page - 1).saturating_mul(size);
    let search = q.search.trim();
    let data = state.db.with_conn(|c| {
        let through = match q.through {
            Some(id) => id,
            None => c.query_row("SELECT COALESCE(MAX(id),0) FROM tasks", [], |r| {
                r.get::<_, i64>(0)
            })?,
        };
        let (total, finished): (i64, i64) = c.query_row(
            &format!(
                "SELECT COUNT(*),COUNT(*) FILTER(WHERE {CLEARABLE}) FROM tasks WHERE {FILTER}"
            ),
            params![through, q.status, search, actions],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut stmt = c.prepare(&format!(
            "SELECT id,package,action,target,status,created_at,finished_at
             FROM tasks WHERE {FILTER} ORDER BY id DESC LIMIT ?5 OFFSET ?6"
        ))?;
        let items = stmt
            .query_map(
                params![through, q.status, search, actions, size, offset],
                |r| {
                    Ok(json!({
                        "id":r.get::<_,i64>(0)?,
                        "package":r.get::<_,String>(1)?,
                        "action":r.get::<_,String>(2)?,
                        "target":r.get::<_,String>(3)?,
                        "status":r.get::<_,String>(4)?,
                        "created_at":r.get::<_,i64>(5)?,
                        "finished_at":r.get::<_,Option<i64>>(6)?
                    }))
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(
            json!({"total":total,"finished":finished,"items":items,"through":through,
             "page":page,"page_size":size,"server_time":jiff::Timestamp::now().as_second()}),
        )
    })?;
    ok_value(data)
}

pub async fn clear_task_logs(
    State(state): State<AppState>,
    Query(q): Query<TaskLogsQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let actions = q.actions()?;
    let (Some(through), Some(expected)) = (q.through, q.expected_count) else {
        return Err(ApiError::bad_request(
            "refresh the task selection before clearing",
        ));
    };
    if through <= 0 || expected <= 0 {
        return Err(ApiError::bad_request("no finished tasks selected"));
    }
    let cleared = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let count = tx.execute(&format!("DELETE FROM tasks WHERE {CLEARABLE} AND {FILTER}"), params![through, q.status, q.search.trim(), actions])?;
        if count as i64 != expected {
            return Ok(false);
        }
        tx.execute("DELETE FROM task_checkpoints WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id=task_checkpoints.task_id)", [])?;
        // Transfer the current slot to active_from before removing its run record.
        // A restart within the same UTC minute must not launch that job a second time.
        let slot = jiff::Timestamp::now().as_second().div_euclid(60);
        tx.execute(
            "UPDATE schedules SET active_from=?1+1 WHERE active_from<=?1 AND id IN (
              SELECT schedule_id FROM schedule_runs r WHERE r.minute=?1
              AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=r.task_id))",
            [slot],
        )?;
        tx.execute("DELETE FROM schedule_runs WHERE NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=schedule_runs.task_id)", [])?;
        tx.commit()?;
        Ok(true)
    })?;
    if !cleared {
        return Err(ApiError {
            status: StatusCode::CONFLICT,
            message: "log selection changed".into(),
        });
    }
    state.db.log_operation(
        "logs",
        "clear_tasks",
        &format!("tasks · {expected} · id ≤ {through}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"cleared":true,"count":expected}))
}
