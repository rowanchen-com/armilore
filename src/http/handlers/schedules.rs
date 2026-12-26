//! Scheduled panel backups and backup verification: list, create or update, run now and
//! delete. The scheduler itself lives in [`crate::jobs`].

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::jobs::{self, Cron};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

/// Each schedule with its next run (if enabled) and its most recent task.
pub async fn list_schedules(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let now = Timestamp::now().as_second();
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT s.id,s.name,s.expression,s.action,s.target,s.enabled,s.retain,s.created_at,t.id,t.status,t.created_at,t.output,s.backup_scope,s.storage_id,s.database_name
         FROM schedules s LEFT JOIN tasks t ON t.id=(SELECT max(task_id) FROM schedule_runs WHERE schedule_id=s.id) ORDER BY s.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let expr: String = r.get(2)?;
            let enabled: bool = r.get(5)?;
            let next = if enabled {
                Cron::parse(&expr).ok().and_then(|cron| cron.next(now))
            } else {
                None
            };
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "expression": expr,
                "action": r.get::<_, String>(3)?,
                "target": r.get::<_, String>(4)?,
                "enabled": enabled,
                "retain": r.get::<_, i64>(6)?,
                "created_at": r.get::<_, i64>(7)?,
                "next": next,
                "last_id": r.get::<_, Option<i64>>(8)?,
                "last_status": r.get::<_, Option<String>>(9)?,
                "last_run": r.get::<_, Option<i64>>(10)?,
                "last_output": r.get::<_, Option<String>>(11)?, "backup_scope":r.get::<_,String>(12)?, "storage_id":r.get::<_,i64>(13)?,"database_name":r.get::<_,String>(14)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveScheduleRequest {
    id: Option<i64>,
    name: String,
    expression: String,
    action: String,
    #[serde(default)]
    target: String,
    #[serde(default)]
    package: String,
    #[serde(default)]
    retain: i64,
    #[serde(default)]
    storage_id: i64,
    #[serde(default)]
    backup_scope: String,
    #[serde(default)]
    database_name: String,
    enabled: Option<bool>,
}

/// A saved schedule first fires in the next minute, so a past slot never runs.
pub async fn create_schedule(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveScheduleRequest>,
) -> ApiResult {
    let now = Timestamp::now().as_second();
    let name = req.name.trim();
    let expr = req.expression.trim();
    let object = req.action == "object_backup";
    let (scope, target, storage) = if object {
        let scope = req.backup_scope.trim();
        let target = if scope == "panel" {
            "panel"
        } else {
            req.target.trim()
        };
        if !matches!(scope, "panel" | "website" | "database" | "app")
            || target.is_empty()
            || target.len() > 253
            || target.chars().any(char::is_control)
            || req.storage_id < 0
        {
            return Err(ApiError::bad_request("invalid backup policy"));
        }
        (scope, target, req.storage_id)
    } else {
        ("", "", 0)
    };
    if name.is_empty()
        || name.len() > 100
        || !matches!(req.action.as_str(), "backup" | "verify" | "object_backup")
        || !req.package.is_empty()
        || !(0..=365).contains(&req.retain)
    {
        return Err(ApiError::bad_request(
            "Invalid schedule name, action or retention",
        ));
    }
    if Cron::parse(expr).ok().and_then(|c| c.next(now)).is_none() {
        return Err(ApiError::bad_request(
            "Invalid or unreachable 5-field UTC cron expression",
        ));
    }
    let database = if scope == "database" {
        req.database_name.trim()
    } else {
        ""
    };
    crate::backup_engine::database::validate_name(database)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let enabled = req.enabled.unwrap_or(true);
    let retain = if req.action == "backup" || object {
        req.retain
    } else {
        0
    };
    let _lock = crate::ops::lock_resource("schedules").await;
    let id = state.db.with_conn(|c| {
        if scope=="database" && enabled{
            let exists:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM database_profiles WHERE name=?1 AND engine IN ('mysql','postgres'))",[target],|r|r.get(0))?;
            anyhow::ensure!(exists,"database backup requires a MySQL or PostgreSQL profile");
        }
        if storage>0 {
            let exists:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM backup_targets WHERE id=?1)",[storage],|r|r.get(0))?;
            anyhow::ensure!(exists,"storage target not found");
        }
        if let Some(id) = req.id {
            let changed = c.execute(
                "UPDATE schedules SET name=?1,expression=?2,action=?3,enabled=?4,retain=?5,active_from=?6,package='',target=?8,backup_scope=?9,storage_id=?10,database_name=?11 WHERE id=?7",
                params![name, expr, req.action, enabled, retain, now / 60 + 1, id,target,scope,storage,database],
            )?;
            anyhow::ensure!(changed == 1, "schedule no longer exists");
            Ok(id)
        } else {
            c.execute(
                "INSERT INTO schedules(name,expression,action,enabled,retain,active_from,created_at,target,backup_scope,storage_id,database_name) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![name, expr, req.action, enabled, retain, now / 60 + 1, now,target,scope,storage,database],
            )?;
            Ok(c.last_insert_rowid())
        }
    })?;
    state.db.log_operation(
        "schedule",
        if req.id.is_some() { "update" } else { "create" },
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id }))
}

pub async fn run_schedule(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let task = jobs::launch(&state, id, None).map_err(|e| ApiError::bad_request(e.to_string()))?;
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
) -> ApiResult {
    let _lock = crate::ops::lock_resource("schedules").await;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM schedules WHERE id = ?1", params![id])?;
        Ok(())
    })?;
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
