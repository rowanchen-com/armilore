//! Session-only changes to network trust and host maintenance.
use super::*;
use crate::{config::AccessPolicy, http::middleware::ClientChain};

pub(super) async fn read(State(state): State<AppState>, _: AdminSession) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    ok_json(&cfg.policy)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    expected: AccessPolicy,
    policy: AccessPolicy,
}

fn networks(value: &str, trusted: bool) -> Result<String, ApiError> {
    let entries = value
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect::<Vec<_>>();
    if value.len() > 8192 || entries.len() > 128 {
        return Err(ApiError::bad_request("too many IP ranges"));
    }
    let result = crate::auth::tokens::normalize_sources(&entries)
        .map_err(|_| ApiError::bad_request("invalid IP range"))?;
    if trusted && result.lines().any(|s| s.ends_with("/0")) {
        return Err(ApiError::bad_request("cannot trust all proxies"));
    }
    Ok(result)
}

fn proxy(value: &str) -> Result<String, ApiError> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(String::new());
    }
    let invalid = || ApiError::bad_request("expected HTTP or HTTPS proxy origin");
    let url = url::Url::parse(value).map_err(|_| invalid())?;
    if value.len() > 512
        || value.chars().any(|c| c.is_control() || c.is_whitespace())
        || !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || url.port() == Some(0)
        || url.password().is_some()
        || !url.username().is_empty()
        || value.contains('@')
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url.origin().ascii_serialization())
}

pub(super) async fn save(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    axum::Extension(chain): axum::Extension<ClientChain>,
    headers: HeaderMap,
    Json(req): Json<Change>,
) -> ApiResult {
    let mut policy = req.policy;
    policy.allow_ips = networks(&policy.allow_ips, false)?;
    policy.trusted_proxies = networks(&policy.trusted_proxies, true)?;
    policy.proxy = proxy(&policy.proxy)?;
    if !(5..=10080).contains(&policy.session_minutes)
        || !matches!(
            policy.entrance_response,
            0 | 1 | 400 | 403 | 404 | 444 | 500
        )
    {
        return Err(ApiError::bad_request("invalid panel policy"));
    }
    if chain.resolve(&policy).is_none() {
        return Err(ApiError::forbidden("policy would deny this client"));
    }
    let _guard = lock_access_change(&state)?;
    {
        let mut cfg = state
            .config
            .write()
            .map_err(|_| ApiError::internal("config lock"))?;
        if cfg.policy != req.expected {
            return Err(ApiError::conflict("access policy changed"));
        }
        let mut next = cfg.clone();
        next.policy = policy.clone();
        let path = state.layout.config_path();
        if policy.session_minutes < cfg.policy.session_minutes {
            state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                tx.execute(
                    "UPDATE sessions SET expires_at=min(expires_at,unixepoch()+?1)",
                    [i64::from(policy.session_minutes) * 60],
                )?;
                next.save(&path)?;
                if let Err(e) = tx.commit() {
                    cfg.save(&path)?;
                    return Err(e.into());
                }
                Ok(())
            })?;
        } else {
            next.save(&path)?
        }
        *cfg = next;
    }
    state.db.log_operation(
        "panel",
        "policy",
        "access",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_json(policy)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Restart {
    target: String,
    confirm: String,
}

pub(super) async fn restart(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Restart>,
) -> ApiResult {
    let args: &[&str] = match (req.target.as_str(), req.confirm.as_str()) {
        ("panel", "armilore") => &["restart", "armilore.service"],
        ("host", "REBOOT") => &["reboot"],
        _ => return Err(ApiError::bad_request("restart confirmation required")),
    };
    let _guard = lock_access_change(&state)?;
    if state.db.with_conn(crate::tasks::running_count)? != 0 {
        return Err(ApiError::conflict("panel tasks are running"));
    }
    // A single named timer also prevents double submissions before the HTTP response drains.
    let mut command = tokio::process::Command::new("systemd-run");
    let cmd = command
        .args([
            "--quiet",
            "--collect",
            "--unit=armilore-maintenance",
            "--on-active=4s",
            "--timer-property=AccuracySec=1s",
            "/usr/bin/systemctl",
        ])
        .args(args)
        .kill_on_drop(true)
        .status();
    let success = matches!(tokio::time::timeout(std::time::Duration::from_secs(5),cmd).await,Ok(Ok(status)) if status.success());
    state.db.log_operation(
        "panel",
        "restart",
        &req.target,
        &user.username,
        &client_ip(&headers),
        if success { "success" } else { "failed" },
    );
    if !success {
        return Err(ApiError::internal("could not schedule restart"));
    }
    // Keep upgrades and conflicting access changes locked until the timer fires.
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(8)).await;
        drop(_guard);
    });
    ok_value(json!({"scheduled":true}))
}
