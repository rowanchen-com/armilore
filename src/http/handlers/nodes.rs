//! Host node inventory: list, add, edit, remove, single-node and bounded batch TCP probing.

pub mod agent;
pub mod terminal;

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Result, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use futures_util::{StreamExt, stream};
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::extract::DefaultBodyLimit;
    use axum::routing::{get, post, put};

    axum::Router::new()
        .route("/ws/nodes/{id}/terminal", get(terminal::open))
        .route("/nodes", get(list_nodes).post(create_node))
        .route("/nodes/probe-all", post(probe_all_nodes))
        .route("/nodes/{id}/probe", post(probe_node))
        .route("/nodes/{id}/enroll", post(agent::enroll_node))
        .route("/nodes/{id}/agent", get(agent::agent_status))
        .route(
            "/nodes/{id}/rpc",
            post(agent::node_rpc).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route("/nodes/{id}", put(update_node).delete(delete_node))
}

pub async fn list_nodes(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, group_name, host, port, ssh_user, endpoint,
                    CASE WHEN status='online' AND last_seen_at<unixepoch()-180 THEN 'unknown' ELSE status END,
                    latency_ms, last_seen_at, created_at,
                    (SELECT a.server_cert_pem FROM node_agent_tokens a WHERE a.node_id=host_nodes.id AND length(a.sealed_token)>0 AND length(host_nodes.agent_endpoint)>0),
                    CASE WHEN ssh_status='online' AND ssh_last_seen<unixepoch()-180 THEN 'unknown' ELSE ssh_status END,ssh_latency_ms,ssh_last_seen,
                    EXISTS(SELECT 1 FROM node_agent_tokens a WHERE a.node_id=host_nodes.id AND length(a.sealed_token)>0 AND length(a.server_cert_pem)>0 AND length(host_nodes.agent_endpoint)>0)
             FROM host_nodes ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let binding=r.get::<_,Option<String>>(11)?.filter(|v|!v.is_empty()).map(crate::auth::sha256_hex);
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "group": r.get::<_, String>(2)?,
                "host": r.get::<_, String>(3)?,
                "port": r.get::<_, i64>(4)?,
                "ssh_user": r.get::<_, String>(5)?,
                "endpoint": r.get::<_, String>(6)?,
                "status": r.get::<_, String>(7)?,
                "latency_ms": r.get::<_, i64>(8)?,
                "last_seen_at": r.get::<_, i64>(9)?,
                "created_at": r.get::<_, i64>(10)?, "agent_ready":binding.is_some(),"binding":binding,
                "ssh_status":r.get::<_,String>(12)?,"ssh_latency_ms":r.get::<_,i64>(13)?,"ssh_last_seen":r.get::<_,i64>(14)?,"enrolled":r.get::<_,bool>(15)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveNodeRequest {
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

struct ValidatedNode {
    name: String,
    group: String,
    host: String,
    port: i64,
    ssh_user: String,
    endpoint: String,
}

fn validate_node(req: &SaveNodeRequest) -> Result<ValidatedNode> {
    let name = req.name.trim();
    let group = req.group.trim();
    let host = req.host.trim();
    let ssh_user = req.ssh_user.trim();
    let endpoint = req.endpoint.trim();

    ensure!(
        !name.is_empty() && name.chars().count() <= 80 && !name.chars().any(char::is_control),
        "valid node name (1-80 chars) required"
    );
    ensure!(
        group.chars().count() <= 64 && !group.chars().any(char::is_control),
        "group name must be at most 64 characters"
    );
    ensure!(
        !host.is_empty()
            && host.len() <= 253
            && (!host.contains(':') || host.parse::<std::net::Ipv6Addr>().is_ok())
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-' | '_')),
        "valid host address required"
    );
    ensure!(
        (1..=65535).contains(&req.port),
        "port must be between 1 and 65535"
    );
    let user = if ssh_user.is_empty() {
        "root"
    } else {
        ssh_user
    };
    ensure!(
        user.len() <= 64
            && user
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')),
        "invalid SSH username"
    );
    if !endpoint.is_empty() {
        ensure!(
            endpoint.len() <= 256
                && !endpoint
                    .chars()
                    .any(|c| c.is_whitespace() || c.is_control())
                && (endpoint.starts_with("http://") || endpoint.starts_with("https://"))
                && url::Url::parse(endpoint).is_ok_and(|u| {
                    u.host().is_some()
                        && u.username().is_empty()
                        && u.password().is_none()
                        && u.port() != Some(0)
                }),
            "invalid panel URL, expected an HTTP or HTTPS address without credentials"
        );
    }

    Ok(ValidatedNode {
        name: name.to_string(),
        group: group.to_string(),
        host: host.to_string(),
        port: req.port,
        ssh_user: user.to_string(),
        endpoint: endpoint.to_string(),
    })
}

pub async fn create_node(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveNodeRequest>,
) -> ApiResult {
    let node = validate_node(&req).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let now = Timestamp::now().as_second();
    let ip = client_ip(&headers);
    let id = crate::ops::run_audited(
&state.db,
"nodes",
crate::ops::Audit { scope: "node", action: "create", target: &node.name, actor: &user.username, ip: &ip },
        || async {
            state.db.with_conn(|c| {
                c.execute(
                    "INSERT INTO host_nodes (name, group_name, host, port, ssh_user, endpoint, status, latency_ms, last_seen_at, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'unknown', 0, 0, ?7)",
                    params![
                        node.name,
                        node.group,
                        node.host,
                        node.port,
                        node.ssh_user,
                        node.endpoint,
                        now
                    ],
                )?;
                Ok(c.last_insert_rowid())
            })
        },
    )
    .await?;
    ok_value(json!({ "id": id }))
}

pub async fn update_node(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveNodeRequest>,
) -> ApiResult {
    let node = validate_node(&req).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let ip = client_ip(&headers);
    crate::ops::run_audited(
&state.db,
"nodes",
crate::ops::Audit { scope: "node", action: "update", target: &node.name, actor: &user.username, ip: &ip },
        || async {
            let _guard = crate::ops::lock_resource(&format!("agent-rpc:{id}")).await;
            state.db.with_conn(|conn| {
                let c = conn.unchecked_transaction()?;
                let prev: Option<(String, i64)> = c
                    .query_row(
                        "SELECT host, port FROM host_nodes WHERE id = ?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((old_host, old_port)) = prev else {
                    anyhow::bail!("node not found");
                };
                let binding_changed = old_host != node.host;
                if binding_changed {
                    c.execute("DELETE FROM node_agent_tokens WHERE node_id=?1", [id])?;
                }
                c.execute(
                    "UPDATE host_nodes SET name=?2,group_name=?3,host=?4,port=?5,ssh_user=?6,endpoint=?7
                     WHERE id=?1",
                    params![id,node.name,node.group,node.host,node.port,node.ssh_user,node.endpoint],
                )?;
                if binding_changed || old_port != node.port {
                    c.execute(
                        "UPDATE host_nodes SET ssh_status='unknown',ssh_latency_ms=0,ssh_last_seen=0 WHERE id=?1",
                        [id],
                    )?;
                    // With a bound agent the primary health result is its mTLS probe, not SSH.
                    c.execute(
                        "UPDATE host_nodes SET status='unknown',latency_ms=0,last_seen_at=0,
                             agent_endpoint='',agent_status='unknown',agent_latency_ms=0
                         WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM node_agent_tokens WHERE node_id=?1)",
                        [id],
                    )?;
                }
                c.commit()?;
                Ok(())
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "id": id, "saved": true }))
}

async fn probe_single(state: &AppState, id: i64, host: &str, port: i64) -> Result<Value> {
    let target_addr = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };

    let identity:Option<(String,String,String,String,String,String)>=state.db.with_conn(|c|Ok(c.query_row(
        "SELECT n.agent_endpoint,a.server_cert_pem,a.ca_pem,a.client_cert_pem,a.sealed_client_key,a.sealed_token
         FROM host_nodes n JOIN node_agent_tokens a ON a.node_id=n.id WHERE n.id=?1 AND n.host=?2 AND n.port=?3",
        params![id,host,port],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))
    ).optional()?))?;
    let ssh = async {
        let start = Instant::now();
        let result =
            tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(&target_addr)).await;
        let error = match result {
            Ok(Ok(_)) => None,
            Ok(Err(e)) => Some(e.to_string()),
            Err(_) => Some("SSH connection timed out".into()),
        };
        (error, start.elapsed().as_millis() as i64)
    };
    let rpc = async {
        let Some((endpoint, _, ca, cert, key, token)) = &identity else {
            return Ok::<_, anyhow::Error>(None);
        };
        let start = Instant::now();
        let token = crate::agent::unseal(state, id, "token", token)?;
        let key = crate::agent::unseal(state, id, "key", key)?;
        ensure!(!token.is_empty(), "missing agent credentials");
        let response = tokio::time::timeout(
            Duration::from_secs(8),
            crate::agent::client::call_node_rpc(
                endpoint,
                ca,
                cert,
                &key,
                &token,
                "ping",
                json!({}),
            ),
        )
        .await??;
        ensure!(response["pong"] == true, "invalid agent ping response");
        Ok(Some((response, start.elapsed().as_millis() as i64)))
    };
    let ((ssh_error, ssh_ms), agent) = tokio::join!(ssh, rpc);
    let now = Timestamp::now().as_second();
    let ssh_ok = ssh_error.is_none();
    let ssh_status = if ssh_ok { "online" } else { "offline" };
    let (status, agent_status, latency, error) = match &agent {
        Ok(Some((_, ms))) => ("online", "online", *ms, String::new()),
        Ok(None) => (
            ssh_status,
            "unknown",
            if ssh_ok { ssh_ms } else { 0 },
            ssh_error.unwrap_or_default(),
        ),
        Err(e) => ("offline", "offline", 0, format!("Agent: {e}")),
    };
    let pem = identity.as_ref().map(|v| v.1.as_str());
    let last_seen=state.db.with_conn(|c|{
        let tx=c.unchecked_transaction()?;
        let changed=tx.execute(
            "UPDATE host_nodes SET status=?2,latency_ms=?3,last_seen_at=CASE WHEN ?2='online' THEN ?4 ELSE last_seen_at END,
               ssh_status=?5,ssh_latency_ms=?6,ssh_last_seen=CASE WHEN ?5='online' THEN ?4 ELSE ssh_last_seen END,
               agent_status=?7,agent_latency_ms=CASE WHEN ?7='online' THEN ?3 ELSE 0 END
             WHERE id=?1 AND host=?8 AND port=?9 AND (SELECT server_cert_pem FROM node_agent_tokens WHERE node_id=?1) IS ?10",
             params![id,status,latency,now,ssh_status,if ssh_ok{ssh_ms}else{0},agent_status,host,port,pem])?;
        ensure!(changed==1,"node changed during probe");
        if let Ok(Some((data,_)))=&agent{
            tx.execute("UPDATE node_agent_tokens SET last_heartbeat_at=?1,agent_version=?2,os_info=?3 WHERE node_id=?4",
             params![now,data["version"].as_str().unwrap_or(""),data["os"].as_str().unwrap_or(""),id])?;
        }
        let seen=tx.query_row("SELECT last_seen_at FROM host_nodes WHERE id=?1",[id],|r|r.get::<_,i64>(0))?;
        tx.commit()?;Ok(seen)
    })?;
    Ok(
        json!({"id":id,"status":status,"reachable":status=="online","latency_ms":latency,
        "last_seen_at":last_seen,"error":error,"ssh_status":ssh_status,"agent_status":agent_status}),
    )
}

pub async fn probe_node(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let node: Option<(String, String, i64)> = state.db.with_conn(|c| {
        c.query_row(
            "SELECT name, host, port FROM host_nodes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(Into::into)
    })?;
    let Some((name, host, port)) = node else {
        return Err(ApiError::not_found("node not found"));
    };

    let outcome = probe_single(&state, id, &host, port).await?;
    let reachable = outcome["reachable"].as_bool().unwrap_or(false);
    state.db.log_operation(
        "node",
        "probe",
        &format!("{name} ({host}:{port})"),
        &user.username,
        &client_ip(&headers),
        if reachable { "success" } else { "failed" },
    );

    ok_value(outcome)
}

pub async fn probe_all_nodes(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let targets: Vec<(i64, String, i64)> = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, host, port FROM host_nodes ORDER BY id DESC")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;

    let results: Vec<Value> = stream::iter(targets)
        .map(|(id, host, port)| {
            let st = state.clone();
            async move {
                probe_single(&st, id, &host, port).await.unwrap_or_else(
                    |e| json!({"id":id,"reachable":false,"error":e.to_string(),"status":"unknown"}),
                )
            }
        })
        .buffer_unordered(8)
        .collect()
        .await;

    let online = results
        .iter()
        .filter(|r| r["reachable"].as_bool() == Some(true))
        .count();
    state.db.log_operation(
        "node",
        "probe_all",
        &format!("{online}/{} online", results.len()),
        &user.username,
        &client_ip(&headers),
        if online == results.len() {
            "success"
        } else {
            "failed"
        },
    );

    ok_value(json!({
        "total": results.len(),
        "online": online,
        "results": results
    }))
}

pub async fn delete_node(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = id.to_string();
    crate::ops::run_audited(
        &state.db,
        "nodes",
        crate::ops::Audit {
            scope: "node",
            action: "delete",
            target: &target,
            actor: &user.username,
            ip: &ip,
        },
        || async {
            let _guard = crate::ops::lock_resource(&format!("agent-rpc:{id}")).await;
            state.db.with_conn(|conn| {
                let c = conn.unchecked_transaction()?;
                c.execute("DELETE FROM node_agent_tokens WHERE node_id=?1", [id])?;
                c.execute("DELETE FROM host_nodes WHERE id = ?1", params![id])?;
                c.commit()?;
                Ok(())
            })
        },
    )
    .await?;
    ok_value(json!({ "deleted": id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_node_inputs_strictly() {
        let ok = SaveNodeRequest {
            name: "prod-sg-01".into(),
            group: "Asia".into(),
            host: "10.0.0.15".into(),
            port: 2222,
            ssh_user: "ubuntu".into(),
            endpoint: "https://10.0.0.15:18080/armilore".into(),
        };
        assert!(validate_node(&ok).is_ok());

        let bad_port = SaveNodeRequest { port: 70000, ..ok };
        assert!(validate_node(&bad_port).is_err());

        let bad_endpoint = SaveNodeRequest {
            name: "n1".into(),
            group: String::new(),
            host: "10.0.0.1".into(),
            port: 22,
            ssh_user: "root".into(),
            endpoint: "javascript:alert(1)".into(),
        };
        assert!(validate_node(&bad_endpoint).is_err());

        let bad_host = SaveNodeRequest {
            name: "n2".into(),
            group: String::new(),
            host: "10.0.0.1; rm -rf /".into(),
            port: 22,
            ssh_user: "root".into(),
            endpoint: String::new(),
        };
        assert!(validate_node(&bad_host).is_err());
    }
}
