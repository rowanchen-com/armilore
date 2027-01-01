//! Schedule-specific run history and upcoming slots in the selected time zone.
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::AdminUser;
use crate::schedules::calendar::Calendar;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct Preview {
    expression: String,
    timezone: Option<String>,
}

pub async fn preview(_: AdminUser, Json(req): Json<Preview>) -> ApiResult {
    let now = Timestamp::now();
    let zone = req.timezone.as_deref().unwrap_or("UTC");
    let result = Calendar::parse(&req.expression, zone).and_then(|calendar| {
        let times = calendar.upcoming(now.as_second(), 5)?;
        let local: Vec<_> = times.iter().map(|&t| calendar.local_label(t)).collect();
        Ok((times, local))
    });
    match result {
        Ok((times, local)) => ok_value(json!({
            "times": times, "local": local, "server_time_ms": now.as_millisecond()
        })),
        Err(issue) => ok_value(json!({
            "times": [], "local": [], "issue": issue, "server_time_ms": now.as_millisecond()
        })),
    }
}

#[derive(Deserialize)]
pub struct RunFilter {
    before: Option<i64>,
    page_size: Option<usize>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    trigger: String,
    #[serde(default)]
    notification_errors: bool,
}

pub async fn history(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
    Query(query): Query<RunFilter>,
) -> ApiResult {
    if !matches!(
        query.status.as_str(),
        "" | "running" | "success" | "partial" | "failed" | "cancelled" | "interrupted"
    ) || !matches!(query.trigger.as_str(), "" | "manual" | "timer")
        || query.before.is_some_and(|id| id <= 0)
    {
        return Err(ApiError::bad_request("invalid history filter"));
    }
    let page_size = query.page_size.unwrap_or(20).clamp(1, 100);
    let mut rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT t.id AS task_id, r.minute<0 AS manual, t.status, t.created_at, t.finished_at, t.target, t.action,
                    d.channel_name,d.event,d.event_id,d.state,d.attempts,d.detail,d.next_at,d.updated_at,
                    d.schedule_id,d.failures,d.id AS delivery_id,d.payload
             FROM schedule_runs r JOIN tasks t ON t.id=r.task_id
             LEFT JOIN notification_deliveries d ON d.task_id=t.id AND d.schedule_id=r.schedule_id
             WHERE r.schedule_id=?1 AND r.task_id<?2 AND (?3='' OR t.status=?3)
               AND (?4='' OR (r.minute<0)=(?4='manual')) AND (?5=0 OR d.state='failed')
             ORDER BY r.task_id DESC LIMIT ?6",
        )?;
        let rows = stmt.query_map(
            params![
                id,
                query.before.unwrap_or(i64::MAX),
                query.status,
                query.trigger,
                query.notification_errors,
                page_size + 1
            ],
            |row| {
                let notification = if row.get::<_,Option<i64>>("delivery_id")?.is_some(){
                    Some(crate::notifications::receipt(row)?)
                } else {None};
                Ok(json!({
                    "notification":notification,
                    "id": row.get::<_,i64>(0)?,
                    "manual": row.get::<_,bool>(1)?,
                    "status": row.get::<_,String>(2)?,
                    "created_at": row.get::<_,i64>(3)?,
                    "finished_at": row.get::<_,Option<i64>>(4)?,
                    "target": row.get::<_,String>(5)?,
                    "action": row.get::<_,String>(6)?
                }))
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let more = rows.len() > page_size;
    rows.truncate(page_size);
    ok_value(json!({ "items": rows, "more": more, "server_time": Timestamp::now().as_second() }))
}
