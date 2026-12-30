//! MCP gateway administration: status, enable/disable toggle, and scoped access key management.

mod rpc;
mod tools;

pub use rpc::mcp_rpc;

use crate::auth::sha256_hex;
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminSession, AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use tools::{MCP_PROTOCOL_VERSION, MCP_TOOLS};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, post, put};

    axum::Router::new()
        .route("/mcp", get(mcp_status))
        .route("/mcp/toggle", post(mcp_toggle))
        .route("/mcp/keys", post(create_mcp_key))
        .route("/mcp/keys/{id}", put(toggle_mcp_key).delete(delete_mcp_key))
        .route("/mcp/rpc", post(mcp_rpc))
}

pub async fn mcp_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let enabled = state.db.get_setting("mcp_enabled")?.as_deref() == Some("true");
    let keys = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, member_id, tools_json, enabled, expires_at, last_used_at, created_at,
                    expires_at <= unixepoch()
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
                "created_at": r.get::<_, i64>(7)?,
                "expired": r.get::<_, bool>(8)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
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
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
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
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<ToggleMcpRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "mcp",
        crate::ops::Audit {
            scope: "mcp",
            action: "toggle",
            target: if req.enabled { "on" } else { "off" },
            actor: &user.username,
            ip: &ip,
        },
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
    #[serde(default = "read_tools")]
    tools: Vec<String>,
    #[serde(default = "default_days")]
    ttl_days: i64,
}

fn default_days() -> i64 {
    90
}

fn read_tools() -> Vec<String> {
    MCP_TOOLS
        .iter()
        .filter(|tool| tool.scope == "read")
        .map(|tool| tool.name.to_owned())
        .collect()
}

/// A key owned by the calling member, valid for `ttl_days` (1–3650, default 90). Only its
/// SHA-256 is stored; the key is returned once.
pub async fn create_mcp_key(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<CreateMcpKeyRequest>,
) -> ApiResult {
    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "key name is required (max 80 characters)",
        ));
    }
    if req.tools.is_empty() {
        return Err(ApiError::bad_request("select at least one MCP tool"));
    }
    let mut requested_tools = req.tools;
    requested_tools.sort_unstable();
    requested_tools.dedup();
    for name in &requested_tools {
        if !MCP_TOOLS.iter().any(|tool| tool.name == name) {
            return Err(ApiError::bad_request(format!("unknown MCP tool: {name}")));
        }
    }
    if !(1..=3650).contains(&req.ttl_days) {
        return Err(ApiError::bad_request("MCP expiry must be 1 to 3650 days"));
    }

    let raw_key = format!("amcp_{}", random_alnum(36));
    let hash = sha256_hex(&raw_key);
    let now = Timestamp::now().as_second();
    let exp = now + req.ttl_days * 86400;
    let tools_json = serde_json::to_string(&requested_tools)?;
    let ip = client_ip(&headers);

    let id = crate::ops::run_audited(
        &state.db,
        "mcp",
        crate::ops::Audit {
            scope: "mcp",
            action: "create_key",
            target: name,
            actor: &user.username,
            ip: &ip,
        },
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
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<ToggleMcpKeyRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = format!("key#{id}");
    crate::ops::run_audited(
        &state.db,
        "mcp",
        crate::ops::Audit {
            scope: "mcp",
            action: if req.enabled { "enable_key" } else { "disable_key" },
            target: &target,
            actor: &user.username,
            ip: &ip,
        },
        || async {
            state.db.with_conn(|c| {
                let changed = if req.enabled {
                    c.execute(
                        "UPDATE mcp_keys SET enabled = 1
                         WHERE id = ?1 AND expires_at > unixepoch() AND EXISTS(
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
                        "MCP key missing, expired or owner inactive"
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
    AdminSession(user): AdminSession,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = id.to_string();
    crate::ops::run_audited(
        &state.db,
        "mcp",
        crate::ops::Audit {
            scope: "mcp",
            action: "delete_key",
            target: &target,
            actor: &user.username,
            ip: &ip,
        },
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
