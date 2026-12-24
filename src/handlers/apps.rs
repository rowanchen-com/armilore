use crate::app_actions::{prepare_action, PreparedAction};
use crate::handlers::{ApiError, ApiResult, client_ip, ok_json, ok_value, require_admin, require_auth};
use crate::state::AppState;
use crate::store::{ActionSpec, AppPackage, AppPreference};
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Response, StatusCode, header};
use axum::Json;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command as TokioCommand;

const TASK_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_TASK_OUTPUT: usize = 512 * 1024;

pub async fn list_apps(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let packages = state.catalog.list_packages()?;
    ok_json(packages)
}

pub async fn app_logo(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
) -> Result<Response<Body>, ApiError> {
    let Some(path) = state.catalog.logo_path(&id) else {
        return Err(ApiError::not_found("logo not found"));
    };
    let bytes = fs::read(&path).map_err(|_| ApiError::not_found("logo unreadable"))?;
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("image/png")),
        )
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from(bytes))
        .unwrap())
}

#[derive(Deserialize)]
pub struct SavePreferenceRequest {
    pub package: String,
    #[serde(default)]
    pub home: bool,
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub ignored_update: String,
}

pub async fn save_preference(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SavePreferenceRequest>,
) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    if req.package.trim().is_empty() {
        return Err(ApiError::bad_request("package id required"));
    }
    state.catalog.save_preference(&AppPreference {
        package: req.package.trim().to_string(),
        home: req.home,
        position: req.position,
        ignored_update: req.ignored_update,
    })?;
    ok_value(json!({ "saved": true }))
}

#[derive(Deserialize)]
pub struct OrderItem {
    pub package: String,
    pub position: i64,
}

#[derive(Deserialize)]
pub struct SaveOrderRequest {
    pub items: Vec<OrderItem>,
}

pub async fn save_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SaveOrderRequest>,
) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let pairs: Vec<(String, i64)> = req
        .items
        .into_iter()
        .map(|i| (i.package, i.position))
        .collect();
    state.catalog.save_order(&pairs)?;
    ok_value(json!({ "saved": true }))
}

pub async fn list_tasks(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    // Task output can contain host paths and command output; only administrators
    // (session or admin-scope token) may read it. The dashboard still exposes
    // a small sanitized recent-task summary to authenticated viewers.
    let _user = require_admin(&state, &headers)?;
    let tasks = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, package, action, target, status, output, created_at, finished_at
             FROM tasks ORDER BY id DESC LIMIT 100",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "package": r.get::<_, String>(1)?,
                "action": r.get::<_, String>(2)?,
                "target": r.get::<_, String>(3)?,
                "status": r.get::<_, String>(4)?,
                "output": r.get::<_, String>(5)?,
                "created_at": r.get::<_, i64>(6)?,
                "finished_at": r.get::<_, Option<i64>>(7)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(tasks)
}

/// Lightweight task status endpoint used by the App Store action poller. It
/// deliberately omits output so polling does not transfer up to 512 KiB per
/// second; full output remains available from GET /tasks.
pub async fn get_task(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let task = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, status FROM tasks WHERE id = ?1")?;
        let mut rows = stmt.query([id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(json!({
                "id": row.get::<_, i64>(0)?,
                "status": row.get::<_, String>(1)?,
            })))
        } else {
            Ok(None)
        }
    })?;
    match task {
        Some(task) => ok_value(task),
        None => Err(ApiError::not_found("task not found")),
    }
}

#[derive(Deserialize)]
pub struct RunTaskRequest {
    #[serde(default)]
    pub package: String,
    pub action: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub params: BTreeMap<String, String>,
}

pub async fn run_task(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<RunTaskRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let action_id = req.action.trim().to_string();
    if action_id.is_empty() {
        return Err(ApiError::bad_request("action is required"));
    }
    let package_id = req.package.trim().to_string();
    if package_id.is_empty() {
        return Err(ApiError::bad_request("package is required"));
    }

    // Resolve the action from the manifest instead of trusting arbitrary
    // package/action strings. This also guarantees the script path stays in
    // the catalog and the action id is one the package actually declares.
    let package = state
        .catalog
        .list_packages()?
        .into_iter()
        .find(|item| item.id == package_id)
        .ok_or_else(|| ApiError::bad_request(format!("unknown package: {package_id}")))?;
    let action = package
        .actions
        .iter()
        .find(|item| item.id == action_id)
        .cloned()
        .ok_or_else(|| {
            ApiError::bad_request(format!("unsupported action '{action_id}' for {package_id}"))
        })?;
    let prepared = prepare_action(&package, &action, &req.params)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    app_paths(&state, &package).map_err(ApiError::bad_request)?;

    let now = Utc::now().timestamp();
    let initial_output = format!("[armilore] queued action '{}' for '{}'\n", action.id, package.id);
    // Check and insert under the same connection lock so two concurrent
    // requests cannot both queue work for the same application.
    let task_id: Option<i64> = state.db.with_conn(|c| {
        let running: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE package = ?1 AND status = 'running')",
            [&package.id],
            |r| r.get(0),
        )?;
        if running {
            return Ok(None);
        }
        c.execute(
            "INSERT INTO tasks (package, action, target, status, output, created_at)
             VALUES (?1, ?2, ?3, 'running', ?4, ?5)",
            params![&package.id, &action.id, req.target.trim(), initial_output, now],
        )?;
        Ok(Some(c.last_insert_rowid()))
    })?;
    let Some(task_id) = task_id else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    let actor = user.username.clone();
    let ip = client_ip(&headers);
    state
        .db
        .log_operation("task", &action.id, &package.id, &actor, &ip, "started");

    let state = state.clone();
    let package = package.clone();
    let action = action.clone();
    let prepared = prepared.clone();
    let target = req.target.trim().to_string();
    tokio::spawn(async move {
        let (status, output) = execute_action(&state, &package, &action, &prepared).await;
        let done = Utc::now().timestamp();
        // Persist installation state before exposing the terminal task status:
        // clients poll /tasks then read /apps, so a success must never be visible
        // while installed still has the previous value.
        if status == "success" {
            if let Some(installed) = prepared.installed_hint {
                let actual = if installed { prepared.selected_version.as_str() } else { "" };
                if let Err(err) = state.catalog.set_app_installed(&package.id, installed, actual) {
                    tracing::error!("persist app state for {}: {err}", package.id);
                }
            }
        }
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status = ?1, output = ?2, finished_at = ?3 WHERE id = ?4",
                params![status, output, done, task_id],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize task {task_id}: {err}");
        }
        state.db.log_operation(
            "task",
            &action.id,
            if target.is_empty() { &package.id } else { &target },
            &actor,
            &ip,
            &status,
        );
    });

    ok_value(json!({ "id": task_id, "status": "running" }))
}

/// Resolve the package directory and its script, canonicalized and confined to
/// the configured catalog directory.
fn app_paths(state: &AppState, package: &AppPackage) -> Result<(PathBuf, PathBuf), String> {
    let catalog = state
        .catalog
        .catalog_dir()
        .canonicalize()
        .map_err(|err| format!("catalog directory unavailable: {err}"))?;
    let dir = catalog
        .join(&package.id)
        .canonicalize()
        .map_err(|err| format!("package directory unavailable: {err}"))?;
    if !dir.starts_with(&catalog) {
        return Err("package directory is outside the catalog".into());
    }
    let script = dir
        .join("run.sh")
        .canonicalize()
        .map_err(|err| format!("run.sh unavailable: {err}"))?;
    if !script.starts_with(&dir) || !script.is_file() {
        return Err("run.sh is not a regular file inside the package directory".into());
    }
    Ok((dir, script))
}

async fn execute_action(
    state: &AppState,
    package: &AppPackage,
    action: &ActionSpec,
    prepared: &PreparedAction,
) -> (String, String) {
    if state.dev_mode || cfg!(windows) {
        tokio::time::sleep(Duration::from_millis(650)).await;
        return (
            "success".to_string(),
            format!(
                "[armilore] action '{}' on '{}' completed in local preview mode.\n[armilore] no host changes were made.\n",
                action.id, package.id
            ),
        );
    }

    let (dir, script) = match app_paths(state, package) {
        Ok(paths) => paths,
        Err(err) => return ("failed".to_string(), format!("[armilore] {err}\n")),
    };
    let mut command = TokioCommand::new("bash");
    command
        .arg(&script)
        .arg(&action.id)
        .current_dir(&dir)
        .env("ARMILORE_ROOT", &state.layout.root)
        .env("ARMILORE_DEPLOYMENT", &package.deployment)
        .env("ARMILORE_APP_VERSION", &prepared.selected_version);
    if let Some(tag) = state
        .catalog
        .release_tag(&package.id, &prepared.selected_version)
    {
        command.env("ARMILORE_RELEASE_TAG", tag);
    }
    for (key, value) in &prepared.env {
        command.env(key, value);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            return (
                "failed".to_string(),
                format!("[armilore] cannot start run.sh: {err}\n"),
            )
        }
    };
    if let Some(stdin) = prepared.stdin.as_deref() {
        if let Some(mut pipe) = child.stdin.take() {
            if let Err(err) = pipe.write_all(stdin.as_bytes()).await {
                return (
                    "failed".to_string(),
                    format!("[armilore] cannot send action parameters: {err}\n"),
                );
            }
            let _ = pipe.shutdown().await;
        }
    } else {
        let _ = child.stdin.take();
    }

    match tokio::time::timeout(TASK_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => {
            let text = combine_output(&out.stdout, &out.stderr);
            if out.status.success() {
                ("success".to_string(), text)
            } else {
                (
                    "failed".to_string(),
                    format!("{text}\n[armilore] run.sh exited with {}", out.status),
                )
            }
        }
        Ok(Err(err)) => ("failed".to_string(), format!("[armilore] run.sh failed: {err}\n")),
        Err(_) => (
            "failed".to_string(),
            format!(
                "[armilore] action timed out after {} seconds\n",
                TASK_TIMEOUT.as_secs()
            ),
        ),
    }
}

fn combine_output(stdout: &[u8], stderr: &[u8]) -> String {
    let mut text = String::from_utf8_lossy(stdout).into_owned();
    let err = String::from_utf8_lossy(stderr);
    if !err.is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&err);
    }
    if text.len() > MAX_TASK_OUTPUT {
        let mut cut = MAX_TASK_OUTPUT;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n[armilore] output truncated\n");
    }
    text
}
