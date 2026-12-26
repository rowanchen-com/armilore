//! Panel audit logs: operation audit, panel sign-in access logs, daily system logs, and task logs.

use super::common::{
    default_page, default_page_size, default_tail, escape_like, read_log_tail,
    truncate_regular_file, validate_log_filename,
};
use crate::db::classify_ip_location;
use crate::http::error::{ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue};
use jiff::ZonedDateTime;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

// ---------------------------------------------------------------------------
// 1A. Operation Audit Logs
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct OperationLogsQuery {
    #[serde(default)]
    resource: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_page")]
    page: i64,
    #[serde(default = "default_page_size")]
    page_size: i64,
}

pub async fn list_operation_logs(
    State(state): State<AppState>,
    Query(q): Query<OperationLogsQuery>,
    _: AdminUser,
) -> ApiResult {
    let page = q.page.max(1);
    let page_size = q.page_size.clamp(10, 200);
    let offset = (page - 1).saturating_mul(page_size);
    let resource = q.resource.trim().to_string();
    let status = q.status.trim().to_string();
    let search = q.search.trim().to_lowercase();
    let like = escape_like(&search);

    let (items, total, resources) = state.db.with_conn(|c| {
        let mut r_stmt =
            c.prepare("SELECT DISTINCT resource FROM operation_logs ORDER BY resource ASC")?;
        let resources: Vec<String> = r_stmt
            .query_map([], |r| r.get(0))?
            .flatten()
            .filter(|s: &String| !s.is_empty())
            .collect();

        let total: i64 = c.query_row(
            "SELECT COUNT(*) FROM operation_logs
             WHERE (?1 = '' OR resource = ?1)
               AND (?2 = '' OR status = ?2)
               AND (?3 = '' OR LOWER(resource) LIKE ?4 ESCAPE '!' OR LOWER(action) LIKE ?4 ESCAPE '!'
                    OR LOWER(target) LIKE ?4 ESCAPE '!' OR LOWER(actor) LIKE ?4 ESCAPE '!' OR LOWER(client_ip) LIKE ?4 ESCAPE '!')",
            params![resource, status, search, like],
            |r| r.get(0),
        )?;

        let mut stmt = c.prepare(
            "SELECT id, resource, action, target, actor, auth_type, client_ip, status, created_at
             FROM operation_logs
             WHERE (?1 = '' OR resource = ?1)
               AND (?2 = '' OR status = ?2)
               AND (?3 = '' OR LOWER(resource) LIKE ?4 ESCAPE '!' OR LOWER(action) LIKE ?4 ESCAPE '!'
                    OR LOWER(target) LIKE ?4 ESCAPE '!' OR LOWER(actor) LIKE ?4 ESCAPE '!' OR LOWER(client_ip) LIKE ?4 ESCAPE '!')
             ORDER BY id DESC
             LIMIT ?5 OFFSET ?6",
        )?;
        let rows: Vec<Value> = stmt
            .query_map(
                params![resource, status, search, like, page_size, offset],
                |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "resource": r.get::<_, String>(1)?,
                        "action": r.get::<_, String>(2)?,
                        "target": r.get::<_, String>(3)?,
                        "actor": r.get::<_, String>(4)?,
                        "auth_type": r.get::<_, String>(5)?,
                        "client_ip": r.get::<_, String>(6)?,
                        "status": r.get::<_, String>(7)?,
                        "created_at": r.get::<_, i64>(8)?
                    }))
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((rows, total, resources))
    })?;

    ok_value(json!({
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "resources": resources
    }))
}

pub async fn clear_operation_logs(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute("DELETE FROM operation_logs", [])?;
        Ok(())
    })?;
    state.db.log_operation(
        "logs",
        "clear_operations",
        "operation_logs",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "cleared": true }))
}

// ---------------------------------------------------------------------------
// 1B. Panel Access (Sign-In) Logs
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct AccessLogsQuery {
    #[serde(default)]
    status: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_page")]
    page: i64,
    #[serde(default = "default_page_size")]
    page_size: i64,
}

pub async fn list_access_logs(
    State(state): State<AppState>,
    Query(q): Query<AccessLogsQuery>,
    _: AdminUser,
) -> ApiResult {
    let page = q.page.max(1);
    let page_size = q.page_size.clamp(10, 200);
    let offset = (page - 1).saturating_mul(page_size);
    let status = q.status.trim().to_string();
    let search = q.search.trim().to_lowercase();
    let like = escape_like(&search);

    let (items, total) = state.db.with_conn(|c| {
        let total: i64 = c.query_row(
            "SELECT COUNT(*) FROM panel_login_logs
             WHERE (?1 = '' OR status = ?1)
               AND (?2 = '' OR LOWER(username) LIKE ?3 ESCAPE '!' OR LOWER(client_ip) LIKE ?3 ESCAPE '!'
                    OR LOWER(location) LIKE ?3 ESCAPE '!' OR LOWER(user_agent) LIKE ?3 ESCAPE '!')",
            params![status, search, like],
            |r| r.get(0),
        )?;
        let mut stmt = c.prepare(
            "SELECT id, username, client_ip, location, user_agent, status, reason, created_at
             FROM panel_login_logs
             WHERE (?1 = '' OR status = ?1)
               AND (?2 = '' OR LOWER(username) LIKE ?3 ESCAPE '!' OR LOWER(client_ip) LIKE ?3 ESCAPE '!'
                    OR LOWER(location) LIKE ?3 ESCAPE '!' OR LOWER(user_agent) LIKE ?3 ESCAPE '!')
             ORDER BY id DESC
             LIMIT ?4 OFFSET ?5",
        )?;
        let rows: Vec<Value> = stmt
            .query_map(params![status, search, like, page_size, offset], |r| {
                let ip: String = r.get(2)?;
                let loc: String = r.get(3)?;
                let resolved_loc = if loc.is_empty() {
                    classify_ip_location(&ip)
                } else {
                    loc
                };
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "username": r.get::<_, String>(1)?,
                    "client_ip": ip,
                    "location": resolved_loc,
                    "user_agent": r.get::<_, String>(4)?,
                    "status": r.get::<_, String>(5)?,
                    "reason": r.get::<_, String>(6)?,
                    "created_at": r.get::<_, i64>(7)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((rows, total))
    })?;

    ok_value(json!({
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size
    }))
}

pub async fn clear_access_logs(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute("DELETE FROM panel_login_logs", [])?;
        Ok(())
    })?;
    state.db.log_operation(
        "logs",
        "clear_access",
        "panel_login_logs",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "cleared": true }))
}

// ---------------------------------------------------------------------------
// 1C. Panel System Logs (`panel/logs/*.log`)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct SystemLogQuery {
    #[serde(default)]
    file: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_tail")]
    tail: usize,
}

#[derive(Serialize)]
struct LogFileEntry {
    name: String,
    size: u64,
    modified: i64,
}

fn list_panel_log_files(dir: &Path) -> Vec<LogFileEntry> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if validate_log_filename(name).is_err() {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        files.push(LogFileEntry {
            name: name.to_string(),
            size: meta.len(),
            modified,
        });
    }
    // Newest `armilore-YYYY-MM-DD.log` files first, then other logs by mtime desc.
    files.sort_by(|a, b| {
        let a_primary = a.name.starts_with("armilore-");
        let b_primary = b.name.starts_with("armilore-");
        b_primary
            .cmp(&a_primary)
            .then_with(|| b.modified.cmp(&a.modified))
            .then_with(|| b.name.cmp(&a.name))
    });
    files
}

pub async fn get_system_logs(
    State(state): State<AppState>,
    Query(q): Query<SystemLogQuery>,
    _: AdminUser,
) -> ApiResult {
    let dir = state.layout.logs_dir().to_path_buf();
    let files = list_panel_log_files(&dir);
    let selected = if !q.file.trim().is_empty() {
        validate_log_filename(&q.file)?.to_string()
    } else {
        files
            .first()
            .map(|f| f.name.clone())
            .unwrap_or_else(|| format!("armilore-{}.log", ZonedDateTime::now().date()))
    };
    let path = dir.join(&selected);
    let (lines, size) = read_log_tail(&path, q.tail, &q.search).await?;
    let mut resp = ok_value(json!({
        "file": selected,
        "files": files,
        "lines": lines,
        "size": size
    }))?;
    resp.headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(resp)
}

#[derive(Deserialize)]
pub struct ClearSystemLogQuery {
    file: String,
}

pub async fn clear_system_log(
    State(state): State<AppState>,
    Query(q): Query<ClearSystemLogQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let name = validate_log_filename(&q.file)?;
    let path = state.layout.logs_dir().join(name);
    truncate_regular_file(&path).await?;
    state.db.log_operation(
        "logs",
        "clear_system",
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "cleared": true, "file": name }))
}

// ---------------------------------------------------------------------------
// 1D. Task Logs (Paginated view over `tasks`)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct TaskLogsQuery {
    #[serde(default)]
    status: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_page")]
    page: i64,
    #[serde(default = "default_page_size")]
    page_size: i64,
}

pub async fn list_task_logs(
    State(state): State<AppState>,
    Query(q): Query<TaskLogsQuery>,
    _: AdminUser,
) -> ApiResult {
    let page = q.page.max(1);
    let page_size = q.page_size.clamp(10, 200);
    let offset = (page - 1).saturating_mul(page_size);
    let status = q.status.trim().to_string();
    let search = q.search.trim().to_lowercase();
    let like = escape_like(&search);

    let (items, total) = state.db.with_conn(|c| {
        let total: i64 = c.query_row(
            "SELECT COUNT(*) FROM tasks
             WHERE (?1 = '' OR status = ?1)
               AND (?2 = '' OR LOWER(package) LIKE ?3 ESCAPE '!' OR LOWER(action) LIKE ?3 ESCAPE '!' OR LOWER(target) LIKE ?3 ESCAPE '!')",
            params![status, search, like],
            |r| r.get(0),
        )?;
        let mut stmt = c.prepare(
            "SELECT id, package, action, target, status, created_at, finished_at
             FROM tasks
             WHERE (?1 = '' OR status = ?1)
               AND (?2 = '' OR LOWER(package) LIKE ?3 ESCAPE '!' OR LOWER(action) LIKE ?3 ESCAPE '!' OR LOWER(target) LIKE ?3 ESCAPE '!')
             ORDER BY id DESC
             LIMIT ?4 OFFSET ?5",
        )?;
        let rows: Vec<Value> = stmt
            .query_map(params![status, search, like, page_size, offset], |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "package": r.get::<_, String>(1)?,
                    "action": r.get::<_, String>(2)?,
                    "target": r.get::<_, String>(3)?,
                    "status": r.get::<_, String>(4)?,
                    "created_at": r.get::<_, i64>(5)?,
                    "finished_at": r.get::<_, Option<i64>>(6)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((rows, total))
    })?;

    ok_value(json!({
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size
    }))
}

pub async fn clear_task_logs(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute("DELETE FROM tasks WHERE status != 'running'", [])?;
        Ok(())
    })?;
    state.db.log_operation(
        "logs",
        "clear_tasks",
        "tasks",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "cleared": true }))
}
