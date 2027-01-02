//! Local administrator operations. Keep Docker locked through verification and recovery.
use crate::docker::daemon::{self, Edit, ServiceAction};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::http::handlers::finish_change;
use crate::ops::{Audit, run_audited};
use crate::state::AppState;
use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;
use serde_json::json;

pub(super) async fn read(_: AdminUser) -> ApiResult {
    let data = daemon::read_daemon_config()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let mut response = ok_value(data)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    config: Option<daemon::DaemonConfig>,
    raw: Option<String>,
    revision: String,
    confirm_root: Option<String>,
    #[serde(default)]
    restart: bool,
}

pub(super) async fn save(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Save>,
) -> ApiResult {
    let ip = client_ip(&headers);
    finish_change(async move {
        let edit = match (&req.config, &req.raw) {
            (Some(config), None) => Edit::Basic(config),
            (None, Some(raw)) => Edit::Raw(raw),
            _ => return Err(ApiError::bad_request("provide either config or raw")),
        };
        run_audited(
            &state.db,
            "docker",
            Audit {
                scope: "container",
                action: if req.restart { "save.restart" } else { "save" },
                target: "daemon.json",
                actor: &user.username,
                ip: &ip,
            },
            || {
                daemon::save_daemon_config(
                    edit,
                    &req.revision,
                    req.confirm_root.as_deref(),
                    req.restart,
                )
            },
        )
        .await
        .map_err(|err| {
            let message = format!("{err:#}");
            if message.starts_with("daemon.json changed") {
                ApiError::conflict(message)
            } else {
                ApiError::bad_request(message)
            }
        })?;
        ok_value(json!({"saved":true}))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Control {
    action: ServiceAction,
    confirm: bool,
}

pub(super) async fn control(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Control>,
) -> ApiResult {
    if !req.confirm {
        return Err(ApiError::bad_request(
            "confirm the Docker service operation",
        ));
    }
    let ip = client_ip(&headers);
    finish_change(async move {
        let service = run_audited(
            &state.db,
            "docker",
            Audit {
                scope: "container",
                action: req.action.name(),
                target: "docker.service",
                actor: &user.username,
                ip: &ip,
            },
            || req.action.apply(),
        )
        .await
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
        ok_value(json!({"service":service}))
    })
    .await
}
