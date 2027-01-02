//! Root SSH administration is scoped to an interactive administrator.
use super::*;
use crate::{
    host::{checked_host, run_host},
    http::extract::AdminSession,
    ops,
};
use anyhow::{Context, Result, bail, ensure};
use axum::Json;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Action {
    action: String,
    id: Option<String>,
    revision: Option<String>,
    confirm: Option<String>,
}
async fn service() -> Result<(&'static str, String)> {
    for unit in ["sshd.service", "ssh.service"] {
        if let Some(status) = systemd::unit_state(unit).await? {
            return Ok((unit, status));
        }
    }
    bail!("no OpenSSH service")
}
async fn session(id: &str) -> Result<Option<Value>> {
    ensure!(
        !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_alphanumeric()),
        "invalid session"
    );
    let (ok, text) = run_host(
        "loginctl",
        &[
            "show-session",
            id,
            "--property=Name,Remote,Service,RemoteHost,TTY,Leader,TimestampMonotonic",
        ],
    )
    .await?;
    if !ok {
        return Ok(None);
    }
    let field = |key: &str| text.lines().find_map(|s| s.strip_prefix(key)).unwrap_or("");
    if field("Remote=") != "yes" || !matches!(field("Service="), "sshd" | "sshd-session") {
        return Ok(None);
    }
    Ok(Some(
        json!({"id":id,"user":field("Name="),"ip":field("RemoteHost="),"tty":field("TTY="),"revision":crate::auth::sha256_hex(&text)}),
    ))
}
async fn sessions() -> Result<Vec<Value>> {
    let (ok, text) = run_host("loginctl", &["list-sessions", "--no-legend", "--no-pager"]).await?;
    ensure!(ok, "login sessions unavailable");
    let mut sessions = Vec::new();
    for id in text
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .take(128)
    {
        if let Some(s) = session(id).await? {
            sessions.push(s)
        }
    }
    Ok(sessions)
}
fn private(value: Value) -> ApiResult {
    let mut response = ok_value(value)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}
pub(super) async fn view(_: AdminSession) -> ApiResult {
    let (unit, status) = service().await.unwrap_or(("", "unknown".into()));
    let items = tokio::time::timeout(std::time::Duration::from_secs(8), sessions())
        .await
        .ok()
        .and_then(Result::ok);
    private(json!({"unit":unit,"status":status,"sessions":items}))
}
pub(super) async fn perform(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Action>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let kind = match req.action.as_str() {
        "rsa" | "ed25519" => "ssh.generate",
        "disconnect" => "ssh.disconnect",
        "start" | "restart" | "stop" => "ssh.service",
        _ => return Err(ApiError::bad_request("unsupported SSH operation")),
    };
    crate::http::handlers::finish_change(async move {
        let data = ops::run_audited(
            &state.db,
            "system",
            ops::Audit {
                scope: "system",
                action: kind,
                target: &req.action,
                actor: &user.username,
                ip: &ip,
            },
            || async {
                match req.action.as_str() {
                    "rsa" | "ed25519" => {
                        let stage = crate::files::Staging::new(state.layout.tmp_dir())?;
                        let path = stage.path().join("key");
                        let mut args = vec!["-q", "-t", req.action.as_str(), "-C", "armilore", "-N", "", "-f", path.to_str().context("invalid key path")?];
                        if req.action == "rsa" {
                            args.extend(["-b", "4096"])
                        }
                        checked_host("ssh-keygen", &args).await?;
                        Ok(json!({"key":crate::host::read_config(&path)?,"public":crate::host::read_config(&path.with_extension("pub"))?}))
                    }
                    "disconnect" => {
                        let id = req.id.as_deref().context("missing session")?;
                        let current = session(id).await?.context("not an active SSH session")?;
                        ensure!(current["revision"].as_str() == req.revision.as_deref() && req.confirm.as_deref() == Some(id), "SSH session changed");
                        checked_host("loginctl", &["terminate-session", id]).await?;
                        Ok(json!(true))
                    }
                    _ => {
                        let (unit, _) = service().await?;
                        ensure!(req.confirm.as_deref() == Some(unit), "confirm service");
                        if req.action != "stop" {
                            checked_host("sshd", &["-t"]).await?
                        }
                        checked_host("systemctl", &[&req.action, unit]).await?;
                        Ok(json!(true))
                    }
                }
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        private(data)
    })
    .await
}
