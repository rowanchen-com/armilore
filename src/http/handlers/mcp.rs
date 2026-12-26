//! MCP gateway administration: status, enable/disable toggle, and scoped access key management.

mod rpc;
mod tools;

pub use rpc::mcp_rpc;

use crate::auth::sha256_hex;
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use tools::{MCP_PROTOCOL_VERSION, MCP_TOOLS};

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
        .map(|tool| {
            json!({
                "name": tool.name,
                "scope": tool.scope,
                "description": tool.description,
                "inputSchema": (tool.input_schema)()
            })
        })
        .collect();

    ok_value(json!({
        "enabled": enabled,
        "protocol_version": MCP_PROTOCOL_VERSION,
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
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "mcp",
        "mcp",
        "toggle",
        if req.enabled { "on" } else { "off" },
        &user.username,
        &ip,
        || async {
            state
                .db
                .set_setting("mcp_enabled", if req.enabled { "true" } else { "false" })?;
            Ok(())
        },
    )
    .await?;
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
    if user.id == 0 {
        return Err(ApiError::forbidden(
            "an administrator session is required to issue MCP keys",
        ));
    }
    let name = req.name.trim();
    if name.is_empty() || name.len() > 80 {
        return Err(ApiError::bad_request(
            "key name is required (max 80 characters)",
        ));
    }
    let requested_tools: Vec<String> = if req.tools.is_empty() {
        MCP_TOOLS
            .iter()
            .filter(|t| t.scope == "read")
            .map(|t| t.name.to_string())
            .collect()
    } else {
        let mut unique = Vec::new();
        for tool_name in req.tools {
            if !MCP_TOOLS.iter().any(|t| t.name == tool_name) {
                return Err(ApiError::bad_request(format!(
                    "unknown MCP tool: {tool_name}"
                )));
            }
            if !unique.contains(&tool_name) {
                unique.push(tool_name);
            }
        }
        unique
    };

    let raw_key = format!("amcp_{}", random_alnum(36));
    let hash = sha256_hex(&raw_key);
    let now = Timestamp::now().as_second();
    let exp = now + req.ttl_days.clamp(1, 3650) * 86400;
    let tools_json = serde_json::to_string(&requested_tools).unwrap_or_else(|_| "[]".into());
    let ip = client_ip(&headers);

    let id = crate::ops::run_audited(
        &state.db,
        "mcp",
        "mcp",
        "create_key",
        name,
        &user.username,
        &ip,
        || async {
            state.db.with_conn(|c| {
                let created = c.execute(
                    "INSERT INTO mcp_keys (name, member_id, token_hash, tools_json, enabled, expires_at, created_at)
                     SELECT ?1,id,?3,?4,1,?5,?6 FROM users WHERE id=?2 AND enabled=1 AND role='admin'",
                    params![name, user.id, hash, tools_json, exp, now],
                )?;
                anyhow::ensure!(created == 1, "administrator account is no longer active");
                Ok(c.last_insert_rowid())
            })
        },
    )
    .await?;

    ok_value(json!({ "id": id, "token": raw_key, "tools": requested_tools }))
}

#[derive(Deserialize)]
pub struct ToggleMcpKeyRequest {
    enabled: bool,
}

/// Enables or pauses an MCP access key without revoking its secret. Re-enabling verifies
/// that the owning administrator account is still enabled and holds the `admin` role.
pub async fn toggle_mcp_key(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ToggleMcpKeyRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = format!("key#{id}");
    crate::ops::run_audited(
        &state.db,
        "mcp",
        "mcp",
        if req.enabled {
            "enable_key"
        } else {
            "disable_key"
        },
        &target,
        &user.username,
        &ip,
        || async {
            state.db.with_conn(|c| {
                let changed = if req.enabled {
                    c.execute(
                        "UPDATE mcp_keys SET enabled = 1
                         WHERE id = ?1 AND EXISTS(
                           SELECT 1 FROM users WHERE id = mcp_keys.member_id AND role = 'admin' AND enabled = 1
                         )",
                        params![id],
                    )?
                } else {
                    c.execute("UPDATE mcp_keys SET enabled = 0 WHERE id = ?1", params![id])?
                };
                anyhow::ensure!(
                    changed == 1,
                    if req.enabled {
                        "MCP key not found or owning administrator is inactive"
                    } else {
                        "MCP key not found"
                    }
                );
                Ok(())
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "id": id, "enabled": req.enabled }))
}

pub async fn delete_mcp_key(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = id.to_string();
    crate::ops::run_audited(
        &state.db,
        "mcp",
        "mcp",
        "delete_key",
        &target,
        &user.username,
        &ip,
        || async {
            state.db.with_conn(|c| {
                c.execute("DELETE FROM mcp_keys WHERE id = ?1", params![id])?;
                Ok(())
            })
        },
    )
    .await?;
    ok_value(json!({ "deleted": id }))
}
