use crate::handlers::{ApiError, ApiResult, client_ip, ok_json, ok_value, require_admin, require_auth};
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
    pub range: String,
}

fn default_range() -> String {
    "15m".to_string()
}

pub async fn overview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<RangeQuery>,
) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let snap = state.telemetry.snapshot();
    let history = state.telemetry.samples_for_range(&q.range);
    let packages = state.catalog.list_packages().unwrap_or_default();

    let installed_apps: Vec<_> = packages.iter().filter(|p| p.installed).collect();
    // Strictly show ONLY installed apps with preference.home === true on Dashboard Quick Apps
    let quick_apps: Vec<_> = packages
        .iter()
        .filter(|p| p.installed && p.preference.home)
        .cloned()
        .collect();

    let (website_count, schedule_count, recent_tasks, db_profile_count) = state.db.with_conn(|c| {
        let sites: i64 = c.query_row("SELECT COUNT(*) FROM websites", [], |r| r.get(0)).unwrap_or(0);
        let scheds: i64 = c.query_row("SELECT COUNT(*) FROM schedules", [], |r| r.get(0)).unwrap_or(0);
        let dbs: i64 = c.query_row("SELECT COUNT(*) FROM database_profiles", [], |r| r.get(0)).unwrap_or(0);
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
            "installed_apps": installed_apps.len(),
            "catalog_apps": packages.len(),
            "websites": website_count,
            "databases": db_profile_count,
            "containers": 0,
            "schedules": schedule_count
        },
        "quick_apps": quick_apps,
        "recent_tasks": recent_tasks,
        "memo": memo
    }))
}

#[derive(Serialize, Deserialize)]
pub struct AlertRule {
    pub metric: String,
    pub threshold: f64,
    pub enabled: bool,
}

pub async fn get_thresholds(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let rules = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT metric, threshold, enabled FROM alert_rules ORDER BY metric")?;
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
    pub rules: Vec<AlertRule>,
}

pub async fn update_thresholds(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpdateThresholdsRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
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
    state.db.log_operation("monitor", "thresholds", "alert_rules", &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "saved": true }))
}

pub async fn list_alerts(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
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
    pub memo: String,
}

pub async fn save_memo(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SaveMemoRequest>,
) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    state.db.set_setting("dashboard_memo", &req.memo)?;
    ok_value(json!({ "saved": true }))
}

pub async fn system_info(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let snap = state.telemetry.snapshot();
    ok_json(snap)
}

#[derive(Deserialize)]
pub struct KillProcessRequest {
    pub pid: u32,
}

pub async fn kill_process(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<KillProcessRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    if !state.full_host_access||req.pid==std::process::id()||req.pid <= 1 {
        return Err(ApiError::bad_request("refusing to terminate system process"));
    }
    let mut sys = sysinfo::System::new_all();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let pid = sysinfo::Pid::from_u32(req.pid);
    if let Some(proc_ref) = sys.process(pid) {
        if proc_ref.kill() {
            state.db.log_operation("system", "kill_process", &req.pid.to_string(), &user.username, &client_ip(&headers), "success");
            return ok_value(json!({ "killed": true, "pid": req.pid }));
        }
    }
    Err(ApiError::not_found("process not found or permission denied"))
}
