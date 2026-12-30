//! Multi-node Agent mTLS enrollment, status inspection, and remote RPC execution handlers.

use crate::agent::{client as agent_client, pki};
use crate::auth::sha256_hex;
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminSession, AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;

#[derive(Deserialize)]
pub struct EnrollRequest {
    endpoint: String,
    host: String,
    binding: Option<String>,
}

fn private_response(data: Value) -> ApiResult {
    let mut response = ok_value(data)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

fn agent_url(value: &str) -> Result<url::Url, ApiError> {
    let invalid = || {
        ApiError::bad_request(
            "expected an HTTPS agent address without credentials, query or fragment",
        )
    };
    let endpoint = value.trim();
    if !endpoint.starts_with("https://")
        || endpoint.len() > 256
        || endpoint
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(invalid());
    }
    let url = url::Url::parse(endpoint).map_err(|_| invalid())?;
    if url.scheme() != "https"
        || url.host().is_none()
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

/// Generate the agent identity for the address the controller will actually dial.
/// The browser's panel shortcut is unrelated to this mTLS transport.
pub async fn enroll_node(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<EnrollRequest>,
) -> ApiResult {
    let _guard = crate::ops::lock_resource("nodes").await;
    let _node = crate::ops::lock_resource(&format!("agent-rpc:{id}")).await;
    let node: Option<(String, String, Option<String>)> = state.db.with_conn(|c| {
        c.query_row(
            "SELECT n.name, n.host, a.server_cert_pem FROM host_nodes n
             LEFT JOIN node_agent_tokens a ON a.node_id=n.id WHERE n.id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(Into::into)
    })?;
    let Some((name, node_host, current)) = node else {
        return Err(ApiError::not_found("node not found"));
    };
    if node_host != req.host || current.map(sha256_hex) != req.binding {
        return Err(ApiError::conflict(
            "node enrollment changed; refresh before rotating credentials",
        ));
    }
    let url = agent_url(&req.endpoint)?;
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    let listen = if matches!(url.host(), Some(url::Host::Ipv6(_))) {
        "[::]"
    } else {
        "0.0.0.0"
    };
    let port = url.port_or_known_default().unwrap_or(443);
    let agent_endpoint = url.as_str().trim_end_matches('/');
    let bundle = pki::generate_node_mtls_bundle(&name, host)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let raw_token = format!("aagt_{}", random_alnum(36));
    let token_hash = sha256_hex(&raw_token);
    let now = Timestamp::now().as_second();

    state.db.with_conn(|conn| {
        let c=conn.unchecked_transaction()?;
        c.execute(
            "INSERT INTO node_agent_tokens
             (node_id, token_hash, sealed_token, ca_pem, client_cert_pem, sealed_client_key, server_cert_pem, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(node_id) DO UPDATE SET
               token_hash = excluded.token_hash,
               sealed_token = excluded.sealed_token,
               ca_pem = excluded.ca_pem,
               client_cert_pem = excluded.client_cert_pem,
               sealed_client_key = excluded.sealed_client_key,
               server_cert_pem = excluded.server_cert_pem,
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
                now
            ],
        )?;
        c.execute(
            "UPDATE host_nodes SET agent_endpoint=?2,status='unknown',agent_status='unknown',latency_ms=0,agent_latency_ms=0,last_seen_at=0 WHERE id=?1",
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

    let bootstrap_cmd = format!(
        "armilore agent --listen '{listen}:{port}' --ca /opt/armilore/panel/cert/agent-ca.pem --cert /opt/armilore/panel/cert/agent-server.pem --key /opt/armilore/panel/cert/agent-server.key --token-file /opt/armilore/panel/cert/agent.token"
    );
    private_response(json!({
        "node_id": id,
        "binding": sha256_hex(&bundle.server_cert_pem),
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
    let status = state
        .db
        .with_conn(|c| {
            Ok(c.query_row(
            "SELECT n.host,n.agent_endpoint,a.server_cert_pem,a.agent_version,a.os_info,
                    a.last_heartbeat_at,a.created_at
             FROM host_nodes n LEFT JOIN node_agent_tokens a ON a.node_id=n.id WHERE n.id=?1",
            [id],
            |row| {
                let host: String = row.get(0)?;
                let saved: String = row.get(1)?;
                let cert: Option<String> = row.get::<_, Option<String>>(2)?.filter(|v| !v.is_empty());
                let default = crate::agent::default_endpoint(&host);
                Ok(json!({
                    "endpoint": if saved.is_empty() { default.as_str() } else { saved.as_str() },
                    "default_endpoint": default,
                    "enrolled": cert.is_some(),
                    "binding": cert.map(sha256_hex),
                    "agent_version": row.get::<_,Option<String>>(3)?,
                    "os_info": row.get::<_,Option<String>>(4)?,
                    "last_heartbeat_at": row.get::<_,Option<i64>>(5)?,
                    "created_at": row.get::<_,Option<i64>>(6)?,
                }))
            },
        ).optional()?)
        })?
        .ok_or_else(|| ApiError::not_found("node not found"))?;
    private_response(status)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeRpcRequest {
    method: String,
    binding: String,
    #[serde(default)]
    params: Value,
}

mod docker;

/// Calls a structured remote RPC method over mutual TLS against an enrolled node agent.
pub async fn node_rpc(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<NodeRpcRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let sensitive = matches!(req.method.as_str(), "docker.files" | "tasks.log");
    if sensitive && user.id == 0 {
        return Err(ApiError::forbidden(
            "administrator session and selected node required",
        ));
    }
    if matches!(req.method.as_str(), "docker.compose" | "docker.manage") {
        return docker::enqueue(state, id, user.username, headers, ip, req);
    }
    if req.is_write() {
        return crate::http::handlers::finish_change(async move {
            private_response(dispatch_rpc(&state, id, &user.username, &headers, &ip, req).await?)
        })
        .await;
    }
    private_response(dispatch_rpc(&state, id, &user.username, &headers, &ip, req).await?)
}

impl NodeRpcRequest {
    fn is_write(&self) -> bool {
        match self.method.as_str() {
            "docker.files" => !matches!(
                self.params["action"].as_str(),
                Some("list" | "read" | "size")
            ),
            "service.control" => self.params["action"] != "status",
            "docker.action" | "docker.compose" | "docker.manage" | "files.save"
            | "files.restore" | "files.create" | "files.mkdir" | "firewall.create"
            | "firewall.delete" | "firewall.restore" | "firewall.forget" => true,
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
            | "telemetry.history"
            | "distro"
            | "inventory.list"
            | "tasks.log"
            | "docker.list"
            | "docker.detail"
            | "docker.files"
            | "docker.action"
            | "docker.compose"
            | "docker.manage"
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
    let _guard = if mutating {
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
            "SELECT n.name, n.agent_endpoint, a.ca_pem, a.client_cert_pem, a.sealed_client_key, a.sealed_token,a.server_cert_pem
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
    if req.binding != binding {
        return Err(ApiError::bad_request(
            "agent enrollment changed; select the node again",
        ));
    }
    let cli_key = crate::agent::unseal(state, id, "key", &cli_key)?;
    let effective_token = crate::agent::unseal(state, id, "token", &stored_token)?;

    let export = if req.method == "docker.detail" && req.params["export"] == true {
        serde_json::from_value::<crate::docker::Detail>(req.params.clone())
            .ok()
            .and_then(|detail| detail.log_export_target())
    } else {
        None
    };
    let commit = req.method == "docker.manage" && req.params["action"] == "container.commit";
    let batch_member = req.params.get("batch_member").map(|member| {
        (
            req.params["action"].as_str().unwrap_or_default().to_owned(),
            member["id"].as_str().map(str::to_owned),
        )
    });
    let file_audit = if req.method == "docker.files" {
        let operation: crate::docker::files::Request =
            serde_json::from_value(req.params.clone())
                .map_err(|_| ApiError::bad_request("invalid container file request"))?;
        Some(operation.audit())
    } else {
        None
    };
    let audit = if let Some((_, target, _)) = &file_audit {
        format!("{name}:{target}")
    } else if req.method == "tasks.log" {
        format!(
            "{name}:tasks.log:#{}",
            req.params["id"].as_i64().unwrap_or_default()
        )
    } else if req.method == "inventory.list" {
        let kind = req.params["kind"].as_str().unwrap_or_default();
        let kind: String = kind
            .chars()
            .filter(char::is_ascii_lowercase)
            .take(24)
            .collect();
        format!("{name}:inventory.list:{kind}")
    } else if commit {
        format!(
            "{name}:{} → {}",
            req.params["confirm"].as_str().unwrap_or(""),
            req.params["value"].as_str().unwrap_or("")
        )
    } else if let Some(target) = &export {
        format!("{name}:{target}")
    } else if mutating
        || matches!(
            req.method.as_str(),
            "files.read" | "docker.detail" | "logs.tail"
        )
    {
        let target = req.params["target"]
            .as_str()
            .or_else(|| req.params["unit"].as_str())
            .or_else(|| req.params["path"].as_str())
            .or_else(|| req.params["port"].as_str())
            .or_else(|| req.params["marker"].as_str())
            .unwrap_or("");
        let op = req.params["action"].as_str().unwrap_or("");
        let service = if req.method == "docker.compose" {
            serde_json::from_value::<crate::docker::Action>(req.params.clone())
                .ok()
                .map(|action| action.task_target())
        } else {
            None
        };
        let target = service.as_deref().unwrap_or(target);
        format!("{name}:{}:{op}:{target}", req.method)
            .chars()
            .filter(|c| !c.is_control())
            .take(320)
            .collect::<String>()
    } else {
        format!("{name}:{}", req.method)
    };
    let polling = matches!(req.method.as_str(), "telemetry" | "telemetry.history")
        || (matches!(req.method.as_str(), "inventory.list" | "tasks.log")
            && req.params["background"] == true)
        || (req.method == "docker.list"
            && req.params["kind"] == "containers"
            && req.params["background"] == true)
        || (req.method == "docker.detail"
            && matches!(
                req.params["kind"].as_str(),
                Some(
                    "stats"
                        | "batch_stats"
                        | "commit_preview"
                        | "logs"
                        | "compose_logs"
                        | "compose_service_logs"
                        | "compose_services"
                        | "image_progress"
                        | "compose_progress"
                )
            ));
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
          WHERE a.node_id=?1 AND a.server_cert_pem=?2 AND n.agent_endpoint=?3)",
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
    let successful = res
        .as_ref()
        .is_ok_and(|data| match (req.method.as_str(), &batch_member) {
            ("docker.manage", Some((action, pin))) => {
                use crate::docker::replacement::Receipt;
                data["output"].as_str().is_some_and(|output| {
                    matches!(
                        Receipt::decode(output, action, pin.as_deref()),
                        Ok(Receipt::Deployed { .. } | Receipt::Finished | Receipt::Restored)
                    )
                })
            }
            ("docker.manage" | "docker.compose", _) => data["output"].is_string(),
            ("docker.list", _) => data["available"] == true,
            _ => true,
        });
    if let Some((action, _, record)) = file_audit {
        if record || !successful {
            state.db.log_operation(
                "node",
                action,
                &audit,
                username,
                ip,
                if successful { "success" } else { "failed" },
            );
        }
    } else if export.is_some() {
        state.db.log_operation(
            "node",
            "logs.export",
            &audit,
            username,
            ip,
            crate::docker::log_export_status(res.as_ref().ok()),
        );
    } else if commit {
        let status = res
            .as_ref()
            .ok()
            .and_then(|v| v["output"].as_str())
            .map_or("failed", crate::docker::commit_status);
        state
            .db
            .log_operation("node", "container.commit", &audit, username, ip, status);
    } else if !polling || !successful {
        state.db.log_operation(
            "node",
            if mutating { "control" } else { "probe" },
            &audit,
            username,
            ip,
            if successful { "success" } else { "failed" },
        );
    }

    match res {
        Ok(data) => {
            if req.method != "ping" && req.method != "telemetry" {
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
