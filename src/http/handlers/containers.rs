//! Docker inventory and audited operations. Mutations use the same queue as app installation.
use crate::catalog::runner;
use crate::docker::{self, Action};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct Inventory {
    kind: Option<String>,
}

pub async fn list_containers(
    State(state): State<AppState>,
    _: AdminUser,
    Query(query): Query<Inventory>,
) -> ApiResult {
    let kind = query.kind.as_deref().unwrap_or("containers");
    if !matches!(
        kind,
        "containers" | "images" | "networks" | "volumes" | "compose"
    ) {
        return Err(ApiError::bad_request("unknown Docker resource"));
    }
    let base = state.layout.root.join("docker/compose");
    match docker::list(kind, &base).await {
        Ok(items) => {
            ok_value(json!({"available":true,"writable":state.full_host_access,(kind):items}))
        }
        Err(e) => ok_value(
            json!({"available":false,"writable":false,"can_setup":state.full_host_access,"error":format!("{e:#}"),(kind):[]}),
        ),
    }
}

#[derive(Deserialize)]
pub struct Detail {
    kind: String,
    target: String,
    tail: Option<u16>,
}

pub async fn detail(
    State(state): State<AppState>,
    _: AdminUser,
    Query(q): Query<Detail>,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "Docker detail requires Linux host access",
        ));
    }
    let data = docker::detail(
        &q.kind,
        &q.target,
        &state.layout.root.join("docker/compose"),
        q.tail.unwrap_or(200),
    )
    .await
    .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    let mut response = ok_value(data)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn operate(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Action>,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "Docker operations require Linux host access",
        ));
    }
    let args = req
        .validate()
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let Some(id) = runner::queue(&state.db, "docker", &req.action, &req.target)? else {
        return Err(ApiError::bad_request("another Docker task is running"));
    };
    let ip = client_ip(&headers);
    state.db.log_operation(
        "docker",
        &req.action,
        &req.target,
        &user.username,
        &ip,
        "started",
    );
    tokio::spawn(async move {
        let _docker_lock = crate::ops::lock_resource("docker").await;
        let root = state.layout.root.join("docker/compose");
        let result = crate::task_recovery::DOCKER_TASK
            .scope(id, req.execute(&root, &args))
            .await;
        let (status, output) = match result {
            Ok(text) => ("success", text),
            Err(e) if e.is::<crate::task_recovery::Cancelled>() => ("cancelled", e.to_string()),
            // The CLI can echo interpolated configuration on failure. Never store it in task history.
            Err(err)
                if req.action.starts_with("compose.") && err.to_string().starts_with("Docker ") =>
            {
                (
                    "failed",
                    format!(
                        "{} failed. Check Compose configuration, Docker daemon and project state.",
                        req.action
                    ),
                )
            }
            Err(err) => ("failed", format!("{err:#}")),
        };
        if let Err(e) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4 AND status='running'",
                rusqlite::params![status, output, jiff::Timestamp::now().as_second(), id],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize Docker task {id}: {e}");
        }
        state.db.log_operation(
            "docker",
            &req.action,
            &req.target,
            &user.username,
            &ip,
            status,
        );
    });
    ok_value(json!({"id":id,"status":"running"}))
}

pub async fn registries(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
    let servers = docker::registry::list().map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({"servers":servers}))
}

pub async fn registry_auth(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<docker::registry::Request>,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden("Linux host access required"));
    }
    req.validate_server()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "docker",
        "docker",
        if req.logout { "logout" } else { "login" },
        &req.server,
        &user.username,
        &ip,
        || req.apply(),
    )
    .await
    .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({"success":true}))
}

#[derive(Deserialize)]
pub struct OverviewQuery {
    disk: Option<bool>,
}

pub async fn overview(_: AdminUser, Query(query): Query<OverviewQuery>) -> ApiResult {
    ok_value(docker::daemon::overview(query.disk.unwrap_or(true)).await)
}

pub async fn disk_usage(_: AdminUser) -> ApiResult {
    let usage = docker::daemon::disk_usage()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"items": usage}))
}

pub async fn templates(_: AdminUser) -> ApiResult {
    ok_value(json!({ "templates": docker::daemon::compose_templates() }))
}

pub async fn get_daemon_config(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let data = docker::daemon::read_daemon_config(state.full_host_access)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(data)
}

#[derive(Deserialize)]
pub struct SaveDaemonRequest {
    config: docker::daemon::DaemonConfig,
    #[serde(default)]
    restart: bool,
}

pub async fn save_daemon_config(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveDaemonRequest>,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "Editing /etc/docker/daemon.json requires Linux host access",
        ));
    }
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "docker",
        "container",
        "save",
        "daemon.json",
        &user.username,
        &ip,
        || async { docker::daemon::save_daemon_config(&req.config, req.restart).await },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "saved": true }))
}
