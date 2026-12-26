//! Dashboard overview, host metrics, alert thresholds and events, the dashboard memo, and
//! process termination.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize)]
pub struct RangeQuery {
    #[serde(default = "default_range")]
    range: String,
    #[serde(default)]
    metrics_only: bool,
}

fn default_range() -> String {
    "15m".to_string()
}

pub async fn overview(
    State(state): State<AppState>,
    Query(q): Query<RangeQuery>,
    _: AuthUser,
) -> ApiResult {
    let snap = state.telemetry.snapshot();
    let telemetry = state.telemetry.clone();
    let range = q.range.clone();
    let history = tokio::task::spawn_blocking(move || telemetry.samples_for_range(&range))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    if q.metrics_only {
        return ok_value(json!({"snapshot":snap,"history":history,"range":q.range}));
    }
    let catalog = state.catalog.clone();
    let (catalog_count, installed_instances) = tokio::task::spawn_blocking(move || {
        (
            catalog.package_count().unwrap_or_default(),
            catalog.list_installed_instances().unwrap_or_default(),
        )
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;

    // Quick apps follow the user-curated Dashboard order (`dashboard_quick_apps`) when set,
    // falling back to instances marked `home = true` in their installed order.
    let ordered_quick: Vec<_> = state
        .catalog
        .load_dashboard_quick_app_ids()?
        .into_iter()
        .filter_map(|id| {
            installed_instances
                .iter()
                .find(|inst| inst.install_id == id)
        })
        .collect();
    let quick_apps: Vec<serde_json::Value> = ordered_quick
        .into_iter()
        .map(|inst| {
            json!({
                "install_id": inst.install_id,
                "id": inst.package,
                "name": inst.app_name,
                "instance_name": inst.name,
                "version": inst.version,
                "has_logo": inst.has_logo,
                "service_status": inst.service_status,
                "deployment": inst.deployment,
                "web_ui": inst.web_ui,
                "port": inst.port
            })
        })
        .collect();

    let (website_count, schedule_count, recent_tasks, db_profile_count) =
        state.db.with_conn(|c| {
            let sites: i64 = c
                .query_row("SELECT COUNT(*) FROM websites", [], |r| r.get(0))
                .unwrap_or(0);
            let scheds: i64 = c
                .query_row("SELECT COUNT(*) FROM schedules", [], |r| r.get(0))
                .unwrap_or(0);
            let dbs: i64 = c
                .query_row("SELECT COUNT(*) FROM database_profiles", [], |r| r.get(0))
                .unwrap_or(0);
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
                .flatten()
                .collect();
            Ok((sites, scheds, tasks, dbs))
        })?;

    let memo = state.db.get_setting("dashboard_memo")?.unwrap_or_default();

    ok_value(json!({
        "snapshot": snap,
        "history": history,
        "range": q.range,
        "summary": {
            "installed_apps": installed_instances.len(),
            "catalog_apps": catalog_count,
            "websites": website_count,
            "databases": db_profile_count,
            "containers": state.telemetry.container_count(),
            "schedules": schedule_count
        },
        "quick_apps": quick_apps,
        "recent_tasks": recent_tasks,
        "memo": memo
    }))
}

#[derive(Serialize, Deserialize)]
pub struct AlertRule {
    metric: String,
    threshold: f64,
    enabled: bool,
}

pub async fn get_thresholds(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let rules = state.db.with_conn(|c| {
        let mut stmt =
            c.prepare("SELECT metric, threshold, enabled FROM alert_rules ORDER BY metric")?;
        let rows = stmt.query_map([], |r| {
            Ok(AlertRule {
                metric: r.get(0)?,
                threshold: r.get(1)?,
                enabled: r.get::<_, i64>(2)? != 0,
            })
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(rules)
}

#[derive(Deserialize)]
pub struct UpdateThresholdsRequest {
    rules: Vec<AlertRule>,
}

/// Unknown metrics are skipped; thresholds are clamped to 10–99 %.
pub async fn update_thresholds(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UpdateThresholdsRequest>,
) -> ApiResult {
    state.db.with_conn(|c| {
        for r in &req.rules {
            if !matches!(r.metric.as_str(), "cpu" | "memory" | "disk") {
                continue;
            }
            let threshold = r.threshold.clamp(10.0, 99.0);
            c.execute(
                "INSERT INTO alert_rules (metric, threshold, enabled) VALUES (?1, ?2, ?3)
                 ON CONFLICT(metric) DO UPDATE SET threshold = excluded.threshold, enabled = excluded.enabled",
                params![r.metric, threshold, if r.enabled { 1i64 } else { 0i64 }],
            )?;
        }
        Ok(())
    })?;
    state.db.log_operation(
        "monitor",
        "thresholds",
        "alert_rules",
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "saved": true }))
}

pub async fn list_alerts(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let events = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, metric, value, threshold, raised_at, resolved_at
             FROM alert_events ORDER BY id DESC LIMIT 50",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "metric": r.get::<_, String>(1)?,
                "value": r.get::<_, f64>(2)?,
                "threshold": r.get::<_, f64>(3)?,
                "raised_at": r.get::<_, i64>(4)?,
                "resolved_at": r.get::<_, Option<i64>>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(events)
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
    ok_json(snap)
}

#[derive(Deserialize)]
pub struct KillProcessRequest {
    pid: u32,
}

/// Needs full host access; refuses PID 0, PID 1 and the panel itself.
pub async fn kill_process(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<KillProcessRequest>,
) -> ApiResult {
    if !state.full_host_access || req.pid == std::process::id() || req.pid <= 1 {
        return Err(ApiError::bad_request(
            "refusing to terminate system process",
        ));
    }
    let mut sys = sysinfo::System::new().map_err(|e| ApiError::internal(e.to_string()))?;
    let pid = sysinfo::Pid::from_u32(req.pid);
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    if sys.process(pid).is_some_and(|process| process.kill()) {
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
