//! Dashboard overview, host metrics, alert thresholds and events, the dashboard memo, and
//! process termination.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
pub(crate) mod alerts;
pub(crate) mod evidence;
pub(crate) mod retention;
pub(crate) mod silence;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post, put};

    axum::Router::new()
        .route("/overview", get(overview))
        .route("/monitor/targets", get(alerts::targets))
        .route(
            "/monitor/thresholds",
            get(alerts::thresholds)
                .post(alerts::create)
                .put(alerts::update),
        )
        .route("/monitor/thresholds/{id}", delete(alerts::remove))
        .route("/monitor/thresholds/{id}/silence", post(silence::set))
        .route("/monitor/alerts", get(alerts::events))
        .route(
            "/monitor/alerts/history",
            get(retention::preview).put(retention::configure),
        )
        .route("/monitor/alerts/history/clear", post(retention::clear))
        .route("/monitor/alerts/{id}/close", post(alerts::close_missing))
        .route("/monitor/alerts/{id}/evidence", get(evidence::read))
        .route("/monitor/alerts/{id}/ack", post(alerts::acknowledge))
        .route("/monitor/alerts/{id}/deliveries", get(alerts::deliveries))
        .route("/monitor/recording", get(recording).put(save_recording))
        .route("/monitor/history/clear", post(clear_metrics))
        .route("/monitor/history", get(metric_history))
        .route("/dashboard/memo", put(save_memo))
        .route("/dashboard/quick-apps", put(save_quick_apps))
        .route("/system/info", get(system_info))
        .route("/system/processes/kill", post(kill_process))
}

#[derive(Deserialize)]
pub struct RangeQuery {
    #[serde(default = "default_range")]
    range: String,
    #[serde(default)]
    metrics_only: bool,
    since: Option<i64>,
}

fn default_range() -> String {
    "15m".to_string()
}

pub async fn overview(
    State(state): State<AppState>,
    Query(q): Query<RangeQuery>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    if !matches!(q.range.as_str(), "15m" | "1h" | "6h" | "24h" | "7d" | "30d") {
        return Err(ApiError::bad_request("invalid metric range"));
    }
    let delta = q
        .since
        .filter(|_| q.metrics_only)
        .and_then(|since| state.telemetry.samples_after(since));
    let incremental = delta.is_some();
    let (mut snap, history) = if let Some(samples) = delta {
        samples
    } else {
        let range = q.range.clone();
        let telemetry = state.telemetry.clone();
        tokio::task::spawn_blocking(move || telemetry.samples_for_range(&range))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?
    };
    let ip = state.resolved_host_ip(&snap.host);
    if ip != snap.host.ip {
        std::sync::Arc::make_mut(&mut snap).host.ip = ip;
    }
    let open_alerts = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT count(*) FROM alert_events WHERE resolved_at IS NULL",
            [],
            |r| r.get::<_, i64>(0),
        )?)
    })?;
    if q.metrics_only {
        return ok_value(
            json!({"open_alerts":open_alerts,"snapshot":snap.as_ref(),"history":history,"range":q.range,"incremental":incremental}),
        );
    }
    let is_admin = user.is_admin();
    let catalog = state.catalog.clone();
    let apps =
        super::apps::read_catalog(move || catalog.dashboard_apps().map_err(ApiError::from)).await?;

    let (website_count, schedule_count, recent_tasks, db_profile_count) =
        state.db.with_conn(|c| {
            let sites: i64 = c.query_row("SELECT COUNT(*) FROM websites", [], |r| r.get(0))?;
            if !is_admin {
                return Ok((sites, None, Vec::new(), None));
            }
            let scheds: i64 = c.query_row("SELECT COUNT(*) FROM schedules", [], |r| r.get(0))?;
            let dbs: i64 =
                c.query_row("SELECT COUNT(*) FROM database_profiles", [], |r| r.get(0))?;
            let mut stmt = c.prepare(
                "SELECT id, package, action, target, status, created_at, finished_at
             FROM tasks ORDER BY id DESC LIMIT 6",
            )?;
            let tasks: Vec<serde_json::Value> = stmt
                .query_map([], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "package": r.get::<_, String>(1)?,
                        "action": r.get::<_, String>(2)?,
                        "target": r.get::<_, String>(3)?,
                        "status": r.get::<_, String>(4)?,
                        "created_at": r.get::<_, i64>(5)?,
                        "finished_at": r.get::<_, Option<i64>>(6)?
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((sites, Some(scheds), tasks, Some(dbs)))
        })?;

    let memo = state.db.get_setting("dashboard_memo")?.unwrap_or_default();

    ok_value(json!({
        "snapshot": snap.as_ref(),
        "open_alerts":open_alerts,
        "history": history,
        "range": q.range,
        "summary": {
            "installed_apps": apps.installed_count,
            "websites": website_count,
            "databases": db_profile_count,
            "containers": is_admin.then(|| state.telemetry.container_count()).flatten(),
            "schedules": schedule_count
        },
        "quick_apps": apps.quick_apps,
        "recent_tasks": recent_tasks,
        "recording":state.telemetry.policy(),
        "memo": memo
    }))
}

async fn recording(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    ok_json(state.telemetry.policy())
}

#[derive(Deserialize)]
struct ChangeRecording {
    settings: crate::telemetry::Policy,
    previous: crate::telemetry::Policy,
}

async fn save_recording(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ChangeRecording>,
) -> ApiResult {
    state
        .telemetry
        .update_policy(req.settings, req.previous)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "monitor",
        "recording.update",
        "metrics",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_json(state.telemetry.policy())
}

#[derive(Deserialize)]
struct ClearMetrics {
    confirm: bool,
}
async fn clear_metrics(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ClearMetrics>,
) -> ApiResult {
    if !req.confirm {
        return Err(ApiError::bad_request("confirmation required"));
    }
    tokio::task::spawn_blocking(move || {
        let result = state.telemetry.clear_metrics();
        state.db.log_operation(
            "monitor",
            "history.clear",
            "metrics",
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        result
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))??;
    ok_value(json!({"ok":true}))
}

pub async fn metric_history(
    State(state): State<AppState>,
    Query(q): Query<crate::telemetry::HistoryQuery>,
    _: AuthUser,
) -> ApiResult {
    let window = q
        .window()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let report =
        tokio::task::spawn_blocking(move || state.db.with_conn(|conn| window.archive(conn)))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))??;
    ok_value(report)
}

#[derive(Deserialize)]
pub struct SaveMemoRequest {
    memo: String,
}

pub async fn save_memo(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<SaveMemoRequest>,
) -> ApiResult {
    state.db.set_setting("dashboard_memo", &req.memo)?;
    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct SaveQuickAppsRequest {
    install_ids: Vec<i64>,
}

pub async fn save_quick_apps(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveQuickAppsRequest>,
) -> ApiResult {
    if req.install_ids.len() > crate::catalog::CatalogService::MAX_DASHBOARD_QUICK_APPS {
        return Err(ApiError::bad_request(format!(
            "at most {} quick apps can be pinned to the dashboard",
            crate::catalog::CatalogService::MAX_DASHBOARD_QUICK_APPS
        )));
    }
    state
        .catalog
        .save_dashboard_quick_apps(&req.install_ids)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    state.db.log_operation(
        "monitor",
        "quick_apps",
        &format!("{} apps", req.install_ids.len()),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "saved": true }))
}

pub async fn system_info(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let snap = state.telemetry.snapshot();
    ok_json(snap.as_ref())
}

#[derive(Deserialize)]
pub struct KillProcessRequest {
    pid: u32,
    started: Option<u64>,
}

/// The monitoring table and this endpoint operate on process leaders only.
pub async fn kill_process(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<KillProcessRequest>,
) -> ApiResult {
    if req.pid <= 1 || req.pid > i32::MAX as u32 {
        return Err(ApiError::bad_request(
            "refusing to terminate system process",
        ));
    }
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    // Pin the process before reading its identity so recycling a PID cannot
    // redirect the signal to an unrelated process.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, req.pid, 0) as i32 };
    if fd < 0 {
        return Err(ApiError::bad_request("cannot pin process identity"));
    }
    // SAFETY: pidfd_open returned a new descriptor owned by this request.
    let handle = unsafe { OwnedFd::from_raw_fd(fd) };
    let mut sys = sysinfo::System::new().map_err(|e| ApiError::internal(e.to_string()))?;
    let pid = sysinfo::Pid::from_u32(req.pid);
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::Some(&[pid]),
        true,
        sysinfo::ProcessRefreshKind::nothing().without_tasks(),
    );
    let process = sys
        .process(pid)
        .ok_or_else(|| ApiError::not_found("process not found"))?;
    if !crate::telemetry::can_terminate(process)
        || req
            .started
            .is_some_and(|start| start != process.start_time())
    {
        return Err(ApiError::bad_request(
            "refusing to terminate protected process or thread",
        ));
    }
    // SAFETY: send a normal termination request only to the pinned process.
    if unsafe {
        libc::syscall(
            libc::SYS_pidfd_send_signal,
            handle.as_raw_fd(),
            libc::SIGTERM,
            std::ptr::null::<libc::siginfo_t>(),
            0,
        )
    } == 0
    {
        state.db.log_operation(
            "system",
            "kill_process",
            &req.pid.to_string(),
            &user.username,
            &client_ip(&headers),
            "success",
        );
        return ok_value(json!({ "killed": true, "pid": req.pid }));
    }
    Err(ApiError::not_found(
        "process not found or permission denied",
    ))
}
