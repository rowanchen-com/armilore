//! Host node inventory: list, add and remove SSH host records.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub async fn list_nodes(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, group_name, host, port, ssh_user, endpoint, created_at
             FROM host_nodes ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "group": r.get::<_, String>(2)?,
                "host": r.get::<_, String>(3)?,
                "port": r.get::<_, i64>(4)?,
                "ssh_user": r.get::<_, String>(5)?,
                "endpoint": r.get::<_, String>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateNodeRequest {
    name: String,
    #[serde(default)]
    group: String,
    host: String,
    #[serde(default = "default_ssh_port")]
    port: i64,
    #[serde(default = "default_ssh_user")]
    ssh_user: String,
    #[serde(default)]
    endpoint: String,
}

fn default_ssh_port() -> i64 {
    22
}
fn default_ssh_user() -> String {
    "root".into()
}

pub async fn create_node(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateNodeRequest>,
) -> ApiResult {
    if req.name.trim().is_empty() || req.host.trim().is_empty() {
        return Err(ApiError::bad_request("name and host required"));
    }
    let now = Utc::now().timestamp();
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO host_nodes (name, group_name, host, port, ssh_user, endpoint, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                req.name.trim(),
                req.group.trim(),
                req.host.trim(),
                req.port,
                req.ssh_user.trim(),
                req.endpoint.trim(),
                now
            ],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation(
        "node",
        "create",
        req.name.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id }))
}

pub async fn delete_node(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute("DELETE FROM host_nodes WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation(
        "node",
        "delete",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
