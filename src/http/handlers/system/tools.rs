use super::*;
use crate::{host::utilities, http::extract::AdminSession, ops};
use axum::Json;
use serde_json::Value;

fn private(value: Value) -> ApiResult {
    let mut response = ok_value(value)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}
pub(super) async fn processes(State(state): State<AppState>, _: AdminSession) -> ApiResult {
    private(json!(state.telemetry.snapshot().processes))
}
pub(super) async fn connections(_: AdminSession) -> ApiResult {
    private(utilities::sockets().await?)
}
#[derive(Deserialize)]
pub(super) struct Inspect {
    pid: u32,
    started: u64,
}
pub(super) async fn inspect(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Inspect>,
) -> ApiResult {
    let data = tokio::task::spawn_blocking(move || utilities::details(req.pid, req.started))
        .await
        .map_err(|_| ApiError::internal("process unavailable"))?;
    state.db.try_log_operation(
        "system",
        "process.read",
        &req.pid.to_string(),
        &user.username,
        &client_ip(&headers),
        if data.is_ok() { "success" } else { "failed" },
    )?;
    private(data?)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Utility {
    action: String,
    target: String,
    port: Option<u16>,
    confirm: Option<String>,
}
pub(super) async fn utility(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Utility>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let kind = match req.action.as_str() {
        "clean" | "scan" | "dns" | "tcp" | "ping"
            if req.target.len() <= 253 && !req.target.chars().any(char::is_control) =>
        {
            req.action.as_str()
        }
        _ => return Err(ApiError::bad_request("unknown operation")),
    };
    let output = ops::run_audited(
        &state.db,
        "host-tools",
        ops::Audit {
            scope: "system",
            target: &req.target,
            action: kind,
            actor: &user.username,
            ip: &ip,
        },
        || async {
            match kind {
                "clean" => {
                    anyhow::ensure!(req.confirm.as_ref() == Some(&req.target), "confirm cleanup");
                    utilities::cleanup(&req.target, true).await
                }
                "scan" => utilities::cleanup(&req.target, false).await,
                _ => utilities::diagnose(kind, &req.target, req.port.unwrap_or(0)).await,
            }
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    private(json!(output))
}
