//! Streamable HTTP MCP JSON-RPC 2.0 endpoint (`POST /{entrance}/api/v1/mcp/rpc`).

use super::tools::{MCP_PROTOCOL_VERSION, MCP_TOOLS, execute_mcp_tool};
use crate::auth::sha256_hex;
use crate::http::extract::client_ip;
use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    #[serde(default)]
    pub jsonrpc: String,
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

struct AuthedMcpKey {
    id: i64,
    name: String,
    actor: String,
    tools: Vec<String>,
}

fn jsonrpc_ok(id: Value, result: Value) -> Response {
    (
        StatusCode::OK,
        Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result
        })),
    )
        .into_response()
}

fn jsonrpc_err(status: StatusCode, id: Value, code: i64, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": code,
                "message": message.into()
            }
        })),
    )
        .into_response()
}

fn authenticate_mcp_key(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<AuthedMcpKey, (StatusCode, i64, &'static str)> {
    let enabled = state
        .db
        .get_setting("mcp_enabled")
        .ok()
        .flatten()
        .as_deref()
        == Some("true");
    if !enabled {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            -32001,
            "MCP gateway is disabled in panel settings",
        ));
    }

    let raw_auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let token = raw_auth
        .strip_prefix("Bearer ")
        .or_else(|| raw_auth.strip_prefix("bearer "))
        .map(str::trim)
        .unwrap_or_default();
    if token.is_empty() || !token.starts_with("amcp_") {
        return Err((
            StatusCode::UNAUTHORIZED,
            -32002,
            "Missing or invalid Bearer MCP key",
        ));
    }

    let hash = sha256_hex(token);
    let now = Timestamp::now().as_second();
    let found = state
        .db
        .with_conn(|c| {
            c.query_row(
                "SELECT k.id, k.name, k.tools_json, k.enabled, k.expires_at,
                        u.username
                 FROM mcp_keys k
                 JOIN users u ON u.id = k.member_id
                 WHERE k.token_hash = ?1 AND u.enabled=1 AND u.role='admin'",
                [&hash],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)? != 0,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(Into::into)
        })
        .ok()
        .flatten();

    let Some((id, name, tools_json, key_enabled, expires_at, actor)) = found else {
        return Err((StatusCode::UNAUTHORIZED, -32002, "Unknown MCP access key"));
    };
    if !key_enabled || expires_at <= now {
        return Err((
            StatusCode::UNAUTHORIZED,
            -32002,
            "MCP access key is disabled or expired",
        ));
    }
    let tools: Vec<String> = serde_json::from_str(&tools_json).unwrap_or_default();
    let _ = state.db.with_conn(|c| {
        c.execute(
            "UPDATE mcp_keys SET last_used_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        Ok(())
    });

    Ok(AuthedMcpKey {
        id,
        name,
        actor,
        tools,
    })
}

fn record_mcp_log(
    state: &AppState,
    key: &AuthedMcpKey,
    tool: &str,
    status: &str,
    ip: &str,
    duration_ms: i64,
) {
    let now = Timestamp::now().as_second();
    if let Err(err) = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO mcp_logs (key_id, key_name, actor, tool, status, client_ip, duration_ms, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![key.id, key.name, key.actor, tool, status, ip, duration_ms, now],
        )?;
        Ok(())
    }) {
        tracing::warn!("record mcp_logs for {}: {err}", tool);
    }
}

/// Real MCP Streamable HTTP endpoint (`POST /{entrance}/api/v1/mcp/rpc`).
/// Authenticates via `Authorization: Bearer amcp_...` (independent of browser cookies).
pub async fn mcp_rpc(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    let req_id = req.id.clone().unwrap_or(Value::Null);
    if !req.jsonrpc.is_empty() && req.jsonrpc != "2.0" {
        return jsonrpc_err(
            StatusCode::BAD_REQUEST,
            req_id,
            -32600,
            "Only JSON-RPC 2.0 is supported",
        );
    }

    let key = match authenticate_mcp_key(&state, &headers) {
        Ok(k) => k,
        Err((status, code, msg)) => return jsonrpc_err(status, req_id, code, msg),
    };
    let ip = client_ip(&headers);

    match req.method.as_str() {
        "initialize" => jsonrpc_ok(
            req_id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "armilore",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        ),
        "notifications/initialized" => StatusCode::ACCEPTED.into_response(),
        "ping" => jsonrpc_ok(req_id, json!({})),
        "tools/list" => {
            let allow_all = key.tools.iter().any(|t| t == "*");
            let tools: Vec<Value> = MCP_TOOLS
                .iter()
                .filter(|t| allow_all || key.tools.iter().any(|allowed| allowed == t.name))
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "inputSchema": (t.input_schema)()
                    })
                })
                .collect();
            jsonrpc_ok(req_id, json!({ "tools": tools }))
        }
        "tools/call" => {
            let params = req.params.unwrap_or_else(|| json!({}));
            let tool_name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            if tool_name.is_empty() {
                return jsonrpc_err(
                    StatusCode::BAD_REQUEST,
                    req_id,
                    -32602,
                    "tools/call requires params.name",
                );
            }
            if !MCP_TOOLS.iter().any(|t| t.name == tool_name) {
                return jsonrpc_err(
                    StatusCode::OK,
                    req_id,
                    -32602,
                    format!("Unknown MCP tool: {tool_name}"),
                );
            }
            let authorized = key
                .tools
                .iter()
                .any(|allowed| allowed == "*" || allowed == tool_name);
            if !authorized {
                record_mcp_log(&state, &key, tool_name, "failed", &ip, 0);
                return jsonrpc_err(
                    StatusCode::FORBIDDEN,
                    req_id,
                    -32003,
                    format!(
                        "Tool '{tool_name}' is not authorized for key '{}'",
                        key.name
                    ),
                );
            }

            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let started = Instant::now();
            let result = execute_mcp_tool(&state, &key.name, &ip, tool_name, &args).await;
            let elapsed_ms = started.elapsed().as_millis() as i64;

            match result {
                Ok(payload) => {
                    record_mcp_log(&state, &key, tool_name, "success", &ip, elapsed_ms);
                    let text = serde_json::to_string_pretty(&payload)
                        .unwrap_or_else(|_| payload.to_string());
                    jsonrpc_ok(
                        req_id,
                        json!({
                            "content": [{ "type": "text", "text": text }],
                            "isError": false
                        }),
                    )
                }
                Err(err) => {
                    record_mcp_log(&state, &key, tool_name, "failed", &ip, elapsed_ms);
                    jsonrpc_ok(
                        req_id,
                        json!({
                            "content": [{ "type": "text", "text": err.to_string() }],
                            "isError": true
                        }),
                    )
                }
            }
        }
        other => jsonrpc_err(
            StatusCode::OK,
            req_id,
            -32601,
            format!("Method not found: {other}"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use axum::body::to_bytes;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, RwLock};

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn test_state() -> (TempTestDir, AppState, String) {
        let dir = TempTestDir::new("mcp");
        let layout = Layout::new(dir.path());
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        db.set_setting("mcp_enabled", "true").unwrap();
        crate::auth::ensure_admin_user(&db, "owner", "local-fixture").unwrap();
        let catalog = CatalogService::new(
            dir.path().join("apps"),
            dir.path().to_path_buf(),
            db.clone(),
        );
        let telemetry = TelemetryService::new(db.clone()).expect("telemetry initialization");
        let cfg = PanelConfig {
            entrance: "armilore".into(),
            ..Default::default()
        };
        let state = AppState {
            layout,
            config: Arc::new(RwLock::new(cfg)),
            db: db.clone(),
            telemetry,
            catalog,
            dev_mode: true,
            tls_active: false,
            full_host_access: false,
        };

        let raw_key = "amcp_testkey1234567890abcdef1234567890";
        let now = Timestamp::now().as_second();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO mcp_keys (name, member_id, token_hash, tools_json, enabled, expires_at, created_at)
                 VALUES ('ci-bot', 1, ?1, ?2, 1, ?3, ?4)",
                params![
                    sha256_hex(raw_key),
                    r#"["armilore.overview","armilore.firewall.status","armilore.certificates.list","armilore.logs.list"]"#,
                    now + 3600,
                    now
                ],
            )?;
            Ok(())
        })
        .unwrap();
        (dir, state, raw_key.to_string())
    }

    async fn call_rpc(
        state: &AppState,
        token: Option<&str>,
        req: JsonRpcRequest,
    ) -> (StatusCode, Value) {
        let mut headers = HeaderMap::new();
        if let Some(t) = token {
            headers.insert(
                axum::http::header::AUTHORIZATION,
                format!("Bearer {t}").parse().unwrap(),
            );
        }
        let resp = mcp_rpc(State(state.clone()), headers, Json(req)).await;
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
        let val = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, val)
    }

    #[tokio::test]
    async fn mcp_rpc_initialize_tools_list_call_and_authorization() {
        let (_dir, state, key) = test_state();

        // 1. initialize
        let (st, body) = call_rpc(
            &state,
            Some(&key),
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(1)),
                method: "initialize".into(),
                params: None,
            },
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["result"]["serverInfo"]["name"], "armilore");

        // 2. tools/list returns ONLY the 4 authorized tools
        let (st, body) = call_rpc(
            &state,
            Some(&key),
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/list".into(),
                params: None,
            },
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["result"]["tools"].as_array().unwrap().len(), 4);

        // 3. tools/call authorized tools succeed and write mcp_logs
        for tool in [
            "armilore.overview",
            "armilore.firewall.status",
            "armilore.certificates.list",
            "armilore.logs.list",
        ] {
            let (st, body) = call_rpc(
                &state,
                Some(&key),
                JsonRpcRequest {
                    jsonrpc: "2.0".into(),
                    id: Some(json!(3)),
                    method: "tools/call".into(),
                    params: Some(json!({ "name": tool, "arguments": {} })),
                },
            )
            .await;
            assert_eq!(st, StatusCode::OK, "tool {tool} status");
            assert_eq!(
                body["result"]["isError"], false,
                "tool {tool} payload: {body}"
            );
        }

        // Verify mcp_logs actually persisted all 4 calls!
        let log_count: i64 = state
            .db
            .with_conn(|c| Ok(c.query_row("SELECT COUNT(*) FROM mcp_logs", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(log_count, 4);

        // 4. tools/call unauthorized write tool is rejected with 403 / -32003
        let (st, body) = call_rpc(
            &state,
            Some(&key),
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(4)),
                method: "tools/call".into(),
                params: Some(json!({ "name": "armilore.backups.create", "arguments": {} })),
            },
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert_eq!(body["error"]["code"], -32003);

        // 5. Missing Bearer token -> 401
        let (st, _) = call_rpc(
            &state,
            None,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(5)),
                method: "ping".into(),
                params: None,
            },
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        // 5b. Paused MCP key (`enabled = 0`) is denied immediately -> 401, re-enabling restores -> 200
        state
            .db
            .with_conn(|c| {
                c.execute("UPDATE mcp_keys SET enabled = 0 WHERE id = 1", [])?;
                Ok(())
            })
            .unwrap();
        let (st, _) = call_rpc(
            &state,
            Some(&key),
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(51)),
                method: "ping".into(),
                params: None,
            },
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        state
            .db
            .with_conn(|c| {
                c.execute("UPDATE mcp_keys SET enabled = 1 WHERE id = 1", [])?;
                Ok(())
            })
            .unwrap();
        let (st, _) = call_rpc(
            &state,
            Some(&key),
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(52)),
                method: "ping".into(),
                params: None,
            },
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // 6. Disabled gateway -> 503
        state.db.set_setting("mcp_enabled", "false").unwrap();
        let (st, _) = call_rpc(
            &state,
            Some(&key),
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(6)),
                method: "ping".into(),
                params: None,
            },
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
    }
}
