//! MCP gateway settings: the on/off switch, the tool catalog, keys and the call history.

use crate::auth::sha256_hex;
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

/// `(name, scope, description)` of every tool the gateway offers.
const MCP_TOOLS: &[(&str, &str, &str)] = &[
    (
        "armilore.overview",
        "read",
        "Get host metrics, CPU, memory, disks and panel summary",
    ),
    (
        "armilore.apps.list",
        "read",
        "List app store packages and installation status",
    ),
    (
        "armilore.websites.list",
        "read",
        "List configured websites and upstream targets",
    ),
    (
        "armilore.tasks.list",
        "read",
        "Inspect recent panel jobs and command output",
    ),
    (
        "armilore.logs.list",
        "read",
        "Read recent audit and operation logs",
    ),
    (
        "armilore.apps.action",
        "write",
        "Execute lifecycle actions on installed packages",
    ),
];

pub async fn mcp_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let enabled = state.db.get_setting("mcp_enabled")?.as_deref() == Some("true");
    let keys = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, member_id, tools_json, enabled, expires_at, last_used_at, created_at
             FROM mcp_keys ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let tools_raw: String = r.get(3)?;
            let tools: Vec<String> = serde_json::from_str(&tools_raw).unwrap_or_default();
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "member_id": r.get::<_, i64>(2)?,
                "tools": tools,
                "enabled": r.get::<_, i64>(4)? != 0,
                "expires_at": r.get::<_, i64>(5)?,
                "last_used_at": r.get::<_, Option<i64>>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    let history = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, key_name, actor, tool, status, client_ip, duration_ms, created_at
             FROM mcp_logs ORDER BY id DESC LIMIT 50",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "key_name": r.get::<_, String>(1)?,
                "actor": r.get::<_, String>(2)?,
                "tool": r.get::<_, String>(3)?,
                "status": r.get::<_, String>(4)?,
                "client_ip": r.get::<_, String>(5)?,
                "duration_ms": r.get::<_, i64>(6)?,
                "created_at": r.get::<_, i64>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;

    let tools: Vec<_> = MCP_TOOLS
        .iter()
        .map(|(name, scope, desc)| json!({ "name": name, "scope": scope, "description": desc }))
        .collect();

    ok_value(json!({
        "enabled": enabled,
        "endpoint": format!("/{}/api/v1/mcp/rpc", state.entrance()),
        "tools": tools,
        "keys": keys,
        "history": history
    }))
}

#[derive(Deserialize)]
pub struct ToggleMcpRequest {
    enabled: bool,
}

pub async fn mcp_toggle(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ToggleMcpRequest>,
) -> ApiResult {
    state
        .db
        .set_setting("mcp_enabled", if req.enabled { "true" } else { "false" })?;
    state.db.log_operation(
        "mcp",
        "toggle",
        if req.enabled { "on" } else { "off" },
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "enabled": req.enabled }))
}

#[derive(Deserialize)]
pub struct CreateMcpKeyRequest {
    name: String,
    #[serde(default)]
    tools: Vec<String>,
    #[serde(default = "default_days")]
    ttl_days: i64,
}

fn default_days() -> i64 {
    90
}

/// A key owned by the calling member, valid for `ttl_days` (1–3650, default 90). Only its
/// SHA-256 is stored; the key is returned once.
pub async fn create_mcp_key(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateMcpKeyRequest>,
) -> ApiResult {
    if req.name.trim().is_empty() {
        return Err(ApiError::bad_request("key name required"));
    }
    let raw_key = format!("amcp_{}", random_alnum(36));
    let hash = sha256_hex(&raw_key);
    let now = Utc::now().timestamp();
    let exp = now + req.ttl_days.clamp(1, 3650) * 86400;
    let tools_json = serde_json::to_string(&req.tools).unwrap_or_else(|_| "[]".into());
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO mcp_keys (name, member_id, token_hash, tools_json, enabled, expires_at, created_at)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
            params![req.name.trim(), user.id, hash, tools_json, exp, now],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation(
        "mcp",
        "create_key",
        req.name.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id, "token": raw_key }))
}

pub async fn delete_mcp_key(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute("DELETE FROM mcp_keys WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation(
        "mcp",
        "delete_key",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
