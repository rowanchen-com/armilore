//! Docker inventory and audited operations. Mutations use the same queue as app installation.
mod daemon;
pub mod image_checks;
pub mod image_import;
mod projects;
mod registries;
mod templates;
pub mod terminal;

use crate::catalog::runner;
use crate::docker::{self, Action};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminSession, AdminUser, client_ip};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, post};

    axum::Router::new()
        .route(
            "/ws/containers/{target}/exec",
            get(terminal::container_exec_ws),
        )
        .route("/containers", get(list_containers))
        .merge(projects::routes())
        .merge(registries::routes())
        .route("/containers/requirements", get(requirements))
        .route("/containers/overview", get(overview))
        .route("/containers/disk-usage", get(disk_usage))
        .merge(templates::routes())
        .route("/containers/daemon", get(daemon::read).put(daemon::save))
        .route("/containers/daemon/action", post(daemon::control))
        .route("/containers/detail", get(detail))
        .route("/containers/stats", post(stats))
        .route(
            "/containers/image-checks",
            get(image_checks::latest)
                .post(image_checks::start)
                .put(image_checks::configure),
        )
        .route("/containers/files", post(files))
        .route("/containers/action", post(operate))
        .route("/containers/images/load/plan", post(image_import::plan))
        .route("/containers/images/load", post(image_import::begin))
        .route(
            "/containers/images/load/{id}/finish",
            post(image_import::finish),
        )
}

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
    let base = state.layout.docker_dir.join("compose");
    match docker::list(kind, &base).await {
        Ok(mut items) => {
            let replacements = docker::protect(&state.layout, kind, &mut items)?;
            ok_value(json!({
                "replacements":replacements,
                "available": true,
                "writable": true,
                "container_files":kind=="containers",
                "batch_stats": kind == "containers",
                "compose_history": kind == "compose",
                "volume_snapshots":kind=="volumes",
                "volume_switch":kind=="volumes",
                "compose_services": matches!(kind, "containers" | "compose"),
                "log_tools":docker::log_tools(kind),
                "container_tools": docker::container_tools(kind, &state.layout),
                "image_tools": docker::image_paths(kind, &state.layout),
                (kind): items
            }))
        }
        Err(e) => {
            let requirements = docker::daemon::requirements(kind == "compose", true).await;
            ok_value(json!({
                "available":false, "writable":false, "requirements":requirements,
                "error":format!("{e:#}"), (kind):[]
            }))
        }
    }
}

#[derive(Deserialize)]
pub struct RequirementsQuery {
    compose: bool,
}

pub async fn requirements(_: AdminUser, Query(query): Query<RequirementsQuery>) -> ApiResult {
    crate::http::error::ok_json(docker::daemon::requirements(query.compose, true).await)
}

pub async fn stats(_: AdminUser, Json(query): Json<docker::StatsRequest>) -> ApiResult {
    let data = docker::sample(query)
        .await
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    ok_value(data)
}

pub async fn detail(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(q): Query<docker::Detail>,
) -> ApiResult {
    let export = q.log_export_target();
    let result = docker::detail(&state.layout, q).await;
    if let Some(target) = export {
        state.db.log_operation(
            "docker",
            "logs.export",
            &target,
            &user.username,
            &client_ip(&headers),
            docker::log_export_status(result.as_ref().ok()),
        );
    }
    let data = result.map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    let mut response = ok_value(data)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn files(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<docker::files::Request>,
) -> ApiResult {
    let writing = req.writes();
    let operation = async move {
        let (action, target, record) = req.audit();
        let result = req.run(&state.layout).await;
        if record || result.is_err() {
            state.db.log_operation(
                "docker",
                action,
                &target,
                &user.username,
                &client_ip(&headers),
                if result.is_ok() { "success" } else { "failed" },
            );
        }
        let mut response = ok_value(result.map_err(|err| ApiError::bad_request(err.to_string()))?)?;
        response.headers_mut().insert(
            "cache-control",
            axum::http::HeaderValue::from_static("no-store"),
        );
        Ok(response)
    };
    if writing {
        super::finish_change(operation).await
    } else {
        operation.await
    }
}

pub async fn operate(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Action>,
) -> ApiResult {
    enqueue(state, user.username, headers, req, None)
}

fn enqueue(
    state: AppState,
    username: String,
    headers: HeaderMap,
    req: Action,
    upload: Option<image_import::Handoff>,
) -> ApiResult {
    if req.action == "docker.setup" {
        crate::host::distro::ensure_supported()
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    let args = if upload.is_some() {
        Vec::new()
    } else {
        req.validate()
            .map_err(|err| ApiError::bad_request(err.to_string()))?
    };
    let target = req.task_target();
    let id = match &upload {
        Some(handoff) => {
            runner::queue::from_upload(&state.db, "docker", &req.action, &target, &handoff.receipt)?
        }
        None => runner::queue::action(&state.db, "docker", &req.action, &target)?,
    };
    let Some(id) = id else {
        return Err(ApiError::bad_request("another Docker task is running"));
    };
    let response = if upload.is_some() {
        json!({"task_id":id})
    } else {
        json!({"id":id,"status":"running","target":target})
    };
    let ip = client_ip(&headers);
    state
        .db
        .log_operation("docker", &req.action, &target, &username, &ip, "started");
    tokio::spawn(async move {
        let _docker_lock = crate::ops::lock_resource("docker").await;
        // A replacement must finish switching or recovering before cancellation.
        // Its batch owns the control handle instead of each individual Docker CLI.
        let result = if docker::replacement_batch(&req.action) {
            req.execute_updates(&state.db, id, &state.layout).await
        } else if req.is_rollout() || req.action == "volume.switch" {
            // Never interrupt Docker during cutover or recovery.
            req.execute(&state.layout, &args, false, |message| {
                docker::record_progress(&state.db, id, message)
            })
            .await
        } else {
            crate::tasks::DOCKER_TASK
                .scope(id, async {
                    let publish = |snapshot| docker::record_progress(&state.db, id, snapshot);
                    if let Some(handoff) = upload {
                        handoff.run(&state.db, id).await
                    } else if req.action.starts_with("batch.") {
                        req.execute_batch(&state.db, id, &state.layout).await
                    } else {
                        req.execute(&state.layout, &args, false, publish).await
                    }
                })
                .await
        };
        let (status, output) = match result {
            Ok(text) => (req.completed_status(&text), text),
            Err(e) if e.is::<crate::tasks::Cancelled>() => ("cancelled", format!("{e:#}")),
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
        state
            .db
            .log_operation("docker", &req.action, &target, &username, &ip, status);
    });
    ok_value(response)
}

#[derive(Deserialize)]
pub struct OverviewQuery {
    disk: Option<bool>,
}

pub async fn overview(
    State(state): State<AppState>,
    _: AdminUser,
    Query(query): Query<OverviewQuery>,
) -> ApiResult {
    let mut overview = docker::daemon::overview(&state.layout, query.disk.unwrap_or(true)).await;
    if overview["available"] == true {
        let (templates, registries): (i64, i64) = state.db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT (SELECT count(*) FROM compose_templates), (SELECT count(*) FROM docker_registries)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })?;
        overview["compose_templates"] = json!(templates);
        overview["registries"] = json!(registries);
    }
    ok_value(overview)
}

pub async fn disk_usage(_: AdminUser) -> ApiResult {
    let usage = docker::daemon::disk_usage()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"items": usage}))
}
