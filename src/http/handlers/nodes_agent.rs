//! Multi-node Agent mTLS enrollment, status inspection, and remote RPC execution handlers.

use crate::agent::{client as agent_client, pki};
use crate::auth::sha256_hex;
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;

/// Generates a fresh per-node mTLS PKI bundle + bearer token, persists the credentials,
/// and returns the agent deployment files + one-line `armilore agent` bootstrap command.
pub async fn enroll_node(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = crate::ops::lock_resource("nodes").await;
    let _node = crate::ops::lock_resource(&format!("agent-rpc:{id}")).await;
    let node: Option<(String, String, String)> = state.db.with_conn(|c| {
        c.query_row(
            "SELECT name, host, endpoint FROM host_nodes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(Into::into)
    })?;
    let Some((name, host, existing_ep)) = node else {
        return Err(ApiError::not_found("node not found"));
    };

    let bundle = pki::generate_node_mtls_bundle(&name, &host)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let raw_token = format!("aagt_{}", random_alnum(36));
    let token_hash = sha256_hex(&raw_token);
    let now = Timestamp::now().as_second();
    let agent_endpoint = if existing_ep.starts_with("https://") {
        existing_ep
    } else {
        if host.parse::<std::net::Ipv6Addr>().is_ok() {
            format!("https://[{host}]:18443")
        } else {
            format!("https://{host}:18443")
        }
    };

    state.db.with_conn(|conn| {
        let c=conn.unchecked_transaction()?;
        c.execute(
            "INSERT INTO node_agent_tokens
             (node_id, token_hash, token_plain, ca_pem, client_cert_pem, client_key_pem, server_cert_pem, server_key_pem, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(node_id) DO UPDATE SET
               token_hash = excluded.token_hash,
               token_plain = excluded.token_plain,
               ca_pem = excluded.ca_pem,
               client_cert_pem = excluded.client_cert_pem,
               client_key_pem = excluded.client_key_pem,
               server_cert_pem = excluded.server_cert_pem,
               server_key_pem = excluded.server_key_pem,
               last_heartbeat_at=0,agent_version='',os_info='',
               created_at = excluded.created_at",
            params![
                id,
                token_hash,
                crate::agent::seal(&state,id,"token",&raw_token)?,
                bundle.ca_pem,
                bundle.client_cert_pem,
                crate::agent::seal(&state,id,"key",&bundle.client_key_pem)?,
                bundle.server_cert_pem,
                "",
                now
            ],
        )?;
        c.execute(
            "UPDATE host_nodes SET endpoint=?2,status='unknown',agent_status='unknown',latency_ms=0,agent_latency_ms=0,last_seen_at=0 WHERE id=?1",
            params![id, agent_endpoint],
        )?;
        c.commit()?;
        Ok(())
    })?;

    state.db.log_operation(
        "node",
        "create_key",
        &format!("agent-mtls:{name}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );

    let bootstrap_cmd = "armilore agent --listen 0.0.0.0:18443 --ca /opt/armilore/panel/cert/agent-ca.pem --cert /opt/armilore/panel/cert/agent-server.pem --key /opt/armilore/panel/cert/agent-server.key --token-file /opt/armilore/panel/cert/agent.token";
    ok_value(json!({
        "node_id": id,
        "endpoint": agent_endpoint,
        "token": raw_token,
        "ca_pem": bundle.ca_pem,
        "server_cert_pem": bundle.server_cert_pem,
        "server_key_pem": bundle.server_key_pem,
        "bootstrap_command": bootstrap_cmd
    }))
}

pub async fn agent_status(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let row: Option<(String, String, i64, i64, bool,String)> = state.db.with_conn(|c| {
        c.query_row(
            "SELECT agent_version, os_info, last_heartbeat_at, created_at, length(token_plain) > 0,server_cert_pem
             FROM node_agent_tokens WHERE node_id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?,r.get(5)?)),
        )
        .optional()
        .map_err(Into::into)
    })?;
    match row {
        Some((version, os_info, last_heartbeat_at, created_at, has_stored_token, server_cert)) => {
            ok_value(json!({
                "enrolled": true,
                "binding":sha256_hex(server_cert),
                "has_stored_token": has_stored_token,
                "agent_version": version,
                "os_info": os_info,
                "last_heartbeat_at": last_heartbeat_at,
                "created_at": created_at
            }))
        }
        None => ok_value(json!({ "enrolled": false, "has_stored_token": false })),
    }
}

#[derive(Deserialize)]
pub struct NodeRpcRequest {
    method: String,
    #[serde(default)]
    binding: String,
    #[serde(default)]
    params: Value,
    /// Optional token override; when omitted, Master uses the stored enrollment token.
    #[serde(default)]
    token: String,
}

/// Calls a structured remote RPC method over mutual TLS against an enrolled node agent.
pub async fn node_rpc(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<NodeRpcRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    if req.method == "docker.compose" {
        let action: crate::docker::Action = serde_json::from_value(req.params.clone())?;
        if !action.action.starts_with("compose.") || req.binding.is_empty() {
            return Err(ApiError::bad_request(
                "select an enrolled node and a Compose action",
            ));
        }
        action
            .validate()
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let task = crate::catalog::runner::queue(
            &state.db,
            &format!("node:{id}:compose"),
            &action.action,
            &action.target,
        )?
        .ok_or_else(|| {
            ApiError::bad_request("a Compose operation is already running on this node")
        })?;
        tokio::spawn(async move {
            let outcome = dispatch_rpc(&state, id, &user.username, &headers, &ip, req).await;
            let (status, output) = match outcome {
                Ok(_) => ("success", format!("{} {}", action.action, action.target)),
                Err(e) => ("failed", e.message.chars().take(1000).collect()),
            };
            if let Err(e)=state.db.with_conn(|c|{
                c.execute("UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4 AND status='running'",
                    params![status,output,Timestamp::now().as_second(),task])?;
                Ok(())
            }){tracing::error!("remote Compose task {task}: {e}");}
        });
        return ok_value(json!({"data":{"id":task,"status":"running"}}));
    }
    if req.is_write() {
        return crate::http::handlers::finish_change(async move {
            ok_value(dispatch_rpc(&state, id, &user.username, &headers, &ip, req).await?)
        })
        .await;
    }
    ok_value(dispatch_rpc(&state, id, &user.username, &headers, &ip, req).await?)
}

impl NodeRpcRequest {
    fn is_write(&self) -> bool {
        match self.method.as_str() {
            "service.control" => self.params["action"] != "status",
            "docker.action" | "docker.compose" | "files.save" | "files.restore"
            | "files.create" | "files.mkdir" | "firewall.create" | "firewall.delete"
            | "firewall.restore" | "firewall.forget" => true,
            _ => false,
        }
    }
}

async fn dispatch_rpc(
    state: &AppState,
    id: i64,
    username: &str,
    headers: &HeaderMap,
    ip: &str,
    mut req: NodeRpcRequest,
) -> Result<Value, ApiError> {
    if !matches!(
        req.method.as_str(),
        "ping"
            | "telemetry"
            | "distro"
            | "docker.list"
            | "docker.detail"
            | "docker.action"
            | "docker.compose"
            | "files.list"
            | "files.read"
            | "files.save"
            | "files.restore"
            | "files.create"
            | "files.mkdir"
            | "firewall.create"
            | "firewall.delete"
            | "firewall.restore"
            | "firewall.forget"
            | "services.scan"
            | "service.control"
            | "firewall.status"
            | "logs.tail"
    ) {
        return Err(ApiError::bad_request("unsupported agent RPC method"));
    }
    let mutating = req.is_write();
    let _guard = if mutating || !req.token.is_empty() {
        let guard = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            crate::ops::lock_resource(&format!("agent-rpc:{id}")),
        )
        .await
        .map_err(|_| ApiError::bad_request("node enrollment busy; refresh and retry"))?;
        if !crate::auth::authenticate_request(&state.db, headers)
            .is_some_and(|u| u.is_admin() && u.username == username)
        {
            return Err(ApiError::unauthorized(
                "administrator authorization expired",
            ));
        }
        Some(guard)
    } else {
        None
    };
    let creds: Option<(String, String, String, String, String, String,String)> =
        state.db.with_conn(|c| {
            c.query_row(
            "SELECT n.name, n.endpoint, a.ca_pem, a.client_cert_pem, a.client_key_pem, a.token_plain,a.server_cert_pem
             FROM host_nodes n
             JOIN node_agent_tokens a ON a.node_id = n.id
             WHERE n.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?,r.get(6)?)),
        )
        .optional()
        .map_err(Into::into)
        })?;
    let Some((name, endpoint, ca_pem, cli_cert, cli_key, stored_token, server_cert)) = creds else {
        return Err(ApiError::bad_request(
            "node is not enrolled for mTLS agent communication",
        ));
    };
    let binding = sha256_hex(&server_cert);
    if req.method.starts_with("firewall.") && mutating {
        let port = state.db.with_conn(|c| {
            Ok(
                c.query_row("SELECT port FROM host_nodes WHERE id=?1", [id], |r| {
                    r.get::<_, u16>(0)
                })?,
            )
        })?;
        let params = req
            .params
            .as_object_mut()
            .ok_or_else(|| ApiError::bad_request("firewall parameters required"))?;
        params.insert("ssh_port".into(), json!(port));
    }
    if (!req.binding.is_empty() || mutating) && (server_cert.is_empty() || req.binding != binding) {
        return Err(ApiError::bad_request(
            "agent enrollment changed; select the node again",
        ));
    }
    let cli_key = crate::agent::unseal(state, id, "key", &cli_key)?;
    let effective_token = if req.token.trim().is_empty() {
        crate::agent::unseal(state, id, "token", &stored_token)?
    } else {
        req.token.trim().to_string()
    };
    if effective_token.is_empty() {
        return Err(ApiError::bad_request(
            "agent token unavailable; please rotate/re-enroll node credentials",
        ));
    }

    let audit = if mutating
        || matches!(
            req.method.as_str(),
            "files.read" | "docker.detail" | "logs.tail"
        ) {
        let target = req.params["target"]
            .as_str()
            .or_else(|| req.params["unit"].as_str())
            .or_else(|| req.params["path"].as_str())
            .or_else(|| req.params["port"].as_str())
            .or_else(|| req.params["marker"].as_str())
            .unwrap_or("");
        let op = req.params["action"].as_str().unwrap_or("");
        format!("{name}:{}:{op}:{target}", req.method)
            .chars()
            .filter(|c| !c.is_control())
            .take(320)
            .collect::<String>()
    } else {
        format!("{name}:{}", req.method)
    };
    let polling = req.method == "telemetry"
        || (req.method == "docker.detail"
            && matches!(req.params["kind"].as_str(), Some("stats" | "logs")));
    // Pin credentials for this request only. Long Docker pulls must not
    // block credential rotation or a different service on this node.
    drop(_guard);
    let started = Instant::now();
    let res = agent_client::call_node_rpc(
        &endpoint,
        &ca_pem,
        &cli_cert,
        &cli_key,
        &effective_token,
        &req.method,
        req.params,
    )
    .await;
    let current =
        state.db.with_conn(|c| {
            Ok(c.query_row(
        "SELECT EXISTS(SELECT 1 FROM node_agent_tokens a JOIN host_nodes n ON n.id=a.node_id
          WHERE a.node_id=?1 AND a.server_cert_pem=?2 AND n.endpoint=?3)",
        params![id,server_cert,endpoint],|r|r.get::<_,bool>(0))?)
        })?;
    if !current {
        state.db.log_operation(
            "node",
            "binding_changed",
            &audit,
            username,
            ip,
            "interrupted",
        );
        return Err(ApiError::bad_request(
            "node enrollment changed during the operation; verify the previous node before retrying",
        ));
    }
    let latency = started.elapsed().as_millis() as i64;
    let now = Timestamp::now().as_second();

    // Continuous refreshes must not fill the audit log with one entry per sample.
    if !polling || res.is_err() {
        state.db.log_operation(
            "node",
            if mutating { "control" } else { "probe" },
            &audit,
            username,
            ip,
            if res.is_ok() { "success" } else { "failed" },
        );
    }

    match res {
        Ok(data) => {
            if !req.token.trim().is_empty() {
                state.db.with_conn(|c|{
                    c.execute("UPDATE node_agent_tokens SET token_plain=?1 WHERE node_id=?2 AND token_hash=?3 AND token_plain=''",
                    params![crate::agent::seal(state,id,"token",&effective_token)?,id,sha256_hex(&effective_token)])?;
                    Ok(())
                })?;
            }
            if req.method != "ping" && req.method != "telemetry" && req.token.is_empty() {
                return Ok(json!({"latency_ms": latency, "data": data}));
            }
            let ver = data["version"].as_str().unwrap_or("");
            let os = data["os"].as_str().unwrap_or("");
            let _ = state.db.with_conn(|c| {
                c.execute(
                    "UPDATE host_nodes SET status='online',agent_status='online',agent_latency_ms=?2,latency_ms=?2,last_seen_at=?3 WHERE id = ?1 AND EXISTS(SELECT 1 FROM node_agent_tokens WHERE node_id=?1 AND server_cert_pem=?4)",
                    params![id, latency, now,server_cert],
                )?;
                c.execute(
                    "UPDATE node_agent_tokens
                     SET agent_version = COALESCE(NULLIF(?2,''), agent_version),
                         os_info = COALESCE(NULLIF(?3,''), os_info),
                         last_heartbeat_at = ?4
                     WHERE node_id = ?1 AND server_cert_pem=?5",
                    params![id, ver, os, now,server_cert],
                )?;
                Ok(())
            });
            Ok(json!({ "latency_ms": latency, "data": data }))
        }
        Err(err) => Err(ApiError::bad_request(err.to_string())),
    }
}
