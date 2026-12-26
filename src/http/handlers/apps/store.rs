//! App Store catalog listing, store sync settings, host limits, logos, README details,
//! and read-only configuration queries.

use crate::catalog::StoreSettings;
use crate::catalog::sync::{self, SyncJob};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Response, StatusCode, header};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;
use std::fs;

#[derive(Deserialize, Default)]
pub struct ListAppsQuery {
    #[serde(default)]
    refresh: Option<String>,
}

pub(super) fn operator_grants(state: &AppState, member: i64) -> anyhow::Result<HashSet<i64>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT install_id FROM app_grants WHERE member_id=?1")?;
        let values = stmt.query_map([member], |r| r.get::<_, i64>(0))?;
        Ok(values.collect::<rusqlite::Result<HashSet<_>>>()?)
    })
}

pub async fn list_apps(
    State(state): State<AppState>,
    Query(q): Query<ListAppsQuery>,
    _: AuthUser,
) -> ApiResult {
    if matches!(q.refresh.as_deref(), Some("1") | Some("true")) {
        state.catalog.invalidate_cache();
    }
    let mut packages = state.catalog.list_packages()?;
    packages.retain(|p| p.deployment != "system");
    for package in &mut packages {
        package
            .alternatives
            .retain(|alt| alt.deployment != "system");
    }
    ok_json(packages)
}

/// Lists all installed instances (`app_installs`), supporting multi-instance container apps
/// and multi-version native runtimes (e.g. PHP 8.3 + PHP 8.4 side-by-side).
pub async fn list_installed(State(state): State<AppState>, AuthUser(user): AuthUser) -> ApiResult {
    let mut items = state.catalog.list_installed_instances()?;
    let grants = if user.role == "operator" {
        operator_grants(&state, user.id)?
    } else {
        Default::default()
    };
    for instance in &mut items {
        instance.can_operate = instance.runner_available
            && state.full_host_access
            && (user.is_admin() || grants.contains(&instance.install_id));
    }
    ok_json(items)
}

pub async fn get_store_settings(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    let mut settings = state.catalog.load_store_settings()?;
    if !user.is_admin() {
        settings.sync_repo_url.clear();
        settings.catalog_path.clear();
        settings.last_sync_message.clear();
    }
    ok_json(settings)
}

pub async fn update_store_settings(
    State(state): State<AppState>,
    _: AdminUser,
    Json(mut req): Json<StoreSettings>,
) -> ApiResult {
    req.sync_repo_url = sync::validate_repo_url(&req.sync_repo_url)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    req.sync_branch = sync::validate_branch(&req.sync_branch)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if !matches!(req.auto_sync_interval_hours, 0 | 3 | 6 | 12 | 24) {
        return Err(ApiError::bad_request(
            "auto_sync_interval_hours must be one of 0, 3, 6, 12, 24",
        ));
    }

    let current = state.catalog.load_store_settings()?;
    let sync_target_changed = req.auto_sync_interval_hours != current.auto_sync_interval_hours
        || req.sync_repo_url != current.sync_repo_url
        || req.sync_branch != current.sync_branch;
    req.last_sync_at = current.last_sync_at;
    req.last_sync_success_at = current.last_sync_success_at;
    req.last_sync_status =
        if req.auto_sync_interval_hours == 0 && current.last_sync_status == "degraded" {
            "idle".to_string()
        } else {
            current.last_sync_status
        };
    req.last_sync_commit = current.last_sync_commit;
    req.last_sync_message = current.last_sync_message;
    req.last_sync_trigger = current.last_sync_trigger;
    req.catalog_path = current.catalog_path;

    let now = jiff::Timestamp::now().as_second();
    if sync_target_changed {
        req.consecutive_failures = 0;
        req.next_auto_sync_at = sync::compute_next_auto_sync(now, req.auto_sync_interval_hours, 0);
    } else {
        req.consecutive_failures = current.consecutive_failures;
        req.next_auto_sync_at = if req.auto_sync_interval_hours > 0
            && current.next_auto_sync_at <= 0
            && current.consecutive_failures < sync::AUTO_SYNC_MAX_FAILURES
        {
            sync::compute_next_auto_sync(
                now,
                req.auto_sync_interval_hours,
                current.consecutive_failures,
            )
        } else {
            current.next_auto_sync_at
        };
    }

    state.catalog.save_store_settings(&req)?;
    ok_json(state.catalog.load_store_settings()?)
}

#[derive(Deserialize, Default)]
pub struct SyncStoreRequest {
    #[serde(default)]
    mode: String,
    #[serde(default)]
    repo_url: String,
    #[serde(default)]
    branch: String,
}

/// Triggers an asynchronous App Store synchronization (remote GitHub/Git fetch or local rescan).
pub async fn sync_app_store(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SyncStoreRequest>,
) -> ApiResult {
    let mode = if req.mode.trim().eq_ignore_ascii_case("local") {
        "local".to_string()
    } else {
        "remote".to_string()
    };
    let settings = state.catalog.load_store_settings()?;
    let repo_url = if req.repo_url.trim().is_empty() {
        settings.sync_repo_url
    } else {
        sync::validate_repo_url(&req.repo_url).map_err(|e| ApiError::bad_request(e.to_string()))?
    };
    let branch = if req.branch.trim().is_empty() {
        settings.sync_branch
    } else {
        sync::validate_branch(&req.branch).map_err(|e| ApiError::bad_request(e.to_string()))?
    };

    let Some(task_id) = sync::queue_sync(&state.db)? else {
        return Err(ApiError::bad_request(
            "another app store synchronization task is already running",
        ));
    };

    let actor = user.username;
    let ip = client_ip(&headers);
    state
        .db
        .log_operation("appstore", "sync", &mode, &actor, &ip, "started");

    sync::spawn(
        state,
        SyncJob {
            task_id,
            mode,
            trigger: "manual".to_string(),
            repo_url,
            branch,
            actor,
            ip,
        },
    );

    ok_value(json!({ "id": task_id, "status": "running" }))
}

/// Real host CPU cores, memory capacity, install root and LAN IP for install/config drawers.
pub async fn host_limits(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let snap = state.telemetry.snapshot();
    let cpu_cores = snap.cpu.cores.max(1);
    let memory_bytes = snap.memory.total;
    let memory_mb = ((memory_bytes as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0;
    let host_ip = snap.host.ips.first().cloned().unwrap_or_default();
    let root_dir = state.layout.root.to_string_lossy().replace('\\', "/");
    ok_value(json!({
        "cpu_cores": cpu_cores,
        "memory_bytes": memory_bytes,
        "memory_mb": memory_mb,
        "root_dir": root_dir,
        "host_ip": host_ip,
    }))
}

#[derive(Deserialize)]
pub struct DetailQuery {
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    locale: Option<String>,
}

/// Returns the app's localized README and optional container `docker-compose.yml` template.
pub async fn app_detail(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    Query(q): Query<DetailQuery>,
    _: AuthUser,
) -> ApiResult {
    let locale = q.locale.as_deref().unwrap_or("zh-CN");
    let Some(detail) = state
        .catalog
        .load_app_detail(&id, q.version.as_deref(), locale)?
    else {
        return Err(ApiError::not_found("application not found"));
    };
    ok_json(detail)
}

/// Returns saved installation configuration by package id.
pub async fn get_app_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    _: AdminUser,
) -> ApiResult {
    let Some(cfg) = state.catalog.load_app_config(&id)? else {
        return Err(ApiError::not_found("application not found"));
    };
    ok_json(cfg)
}

/// Returns saved configuration by `install_id` for multi-instance Params & Compose Diff drawer.
pub async fn get_installed_config(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let Some(cfg) = state.catalog.load_installed_config(install_id)? else {
        return Err(ApiError::not_found("installed instance not found"));
    };
    ok_json(cfg)
}

/// Public, so `<img>` tags can load logos without credentials. Supports strong `ETag`
/// (`If-None-Match` -> `304 Not Modified`) so repeat page loads transfer zero icon bytes.
pub async fn app_logo(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response<Body>, ApiError> {
    let Some(path) = state.catalog.logo_path(&id) else {
        return Err(ApiError::not_found("logo not found"));
    };
    let meta = fs::metadata(&path).map_err(|_| ApiError::not_found("logo unreadable"))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = format!("\"{:x}-{:x}\"", meta.len(), mtime);
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim() == etag)
    {
        return Ok(Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(
                header::CACHE_CONTROL,
                "public, max-age=300, must-revalidate",
            )
            .body(Body::empty())
            .unwrap());
    }
    let bytes = fs::read(&path).map_err(|_| ApiError::not_found("logo unreadable"))?;
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("image/png")),
        )
        .header(header::ETAG, etag)
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(
            header::CACHE_CONTROL,
            "public, max-age=300, must-revalidate",
        )
        .body(Body::from(bytes))
        .unwrap())
}
