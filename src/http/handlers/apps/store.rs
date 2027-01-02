//! App Store catalog listing, store sync settings, host limits, README details,
//! and read-only configuration queries.

use crate::catalog::sync::{self, StoreChanges, SyncKind};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;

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
    AuthUser(user): AuthUser,
) -> ApiResult {
    super::read_catalog(move || {
        if matches!(q.refresh.as_deref(), Some("1") | Some("true")) {
            if user.is_admin() {
                state.db.set_setting("catalog_index_cache", "")?;
            }
            state.catalog.invalidate_cache();
        }
        ok_json(state.catalog.list_packages()?)
    })
    .await
}

/// Lists all installed instances (`app_installs`), supporting multi-instance container apps
/// with independent Compose projects for each installed version.
pub async fn list_installed(State(state): State<AppState>, AuthUser(user): AuthUser) -> ApiResult {
    super::read_catalog(move || {
        let mut items = state.catalog.list_installed_instances()?;
        let grants = if user.role == "operator" {
            operator_grants(&state, user.id)?
        } else {
            Default::default()
        };
        for instance in &mut items {
            instance.can_operate = instance.runner_available
                && (user.is_admin() || grants.contains(&instance.install_id));
        }
        ok_json(items)
    })
    .await
}

pub async fn get_store_settings(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    super::read_catalog(move || {
        let mut settings = state.catalog.load_store_settings()?;
        if !user.is_admin() {
            settings.sync_repo_url.clear();
            settings.catalog_path.clear();
            settings.last_sync_message.clear();
        }
        ok_json(settings.view())
    })
    .await
}

pub async fn update_store_settings(
    State(state): State<AppState>,
    _: AdminUser,
    Json(mut req): Json<StoreChanges>,
) -> ApiResult {
    req.sync_repo_url = req
        .sync_repo_url
        .as_deref()
        .map(sync::validate_repo_url)
        .transpose()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    req.sync_branch = req
        .sync_branch
        .as_deref()
        .map(sync::validate_branch)
        .transpose()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if req
        .auto_sync_interval_hours
        .is_some_and(|v| !matches!(v, 0 | 3 | 6 | 12 | 24))
    {
        return Err(ApiError::bad_request(
            "auto_sync_interval_hours must be one of 0, 3, 6, 12, 24",
        ));
    }

    super::read_catalog(move || {
        let saved = state
            .catalog
            .configure_store(req)?
            .ok_or_else(|| ApiError::conflict("application catalog is being updated"))?;
        ok_json(saved.view())
    })
    .await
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
    let kind = match req.mode.trim().to_ascii_lowercase().as_str() {
        "local" => SyncKind::Local,
        "" | "remote" => SyncKind::Remote,
        _ => return Err(ApiError::bad_request("unknown synchronization mode")),
    };
    if kind == SyncKind::Local && !sync::has_local_catalog(state.catalog.catalog_dir()) {
        return Err(ApiError::conflict("应用商店目录不存在，请先同步远程仓库"));
    }
    let repo =
        sync::validate_repo_url(&req.repo_url).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let branch = if req.branch.trim().is_empty() {
        None
    } else {
        Some(sync::validate_branch(&req.branch).map_err(|e| ApiError::bad_request(e.to_string()))?)
    };
    let ip = client_ip(&headers);
    let Some(mut job) = sync::queue_sync(&state.db, kind, &user.username, &ip)? else {
        return Err(ApiError::conflict(
            "another app store synchronization task is already running",
        ));
    };
    let task_id = job.task_id;
    if !repo.is_empty() {
        job.repo_url = repo;
    }
    if let Some(branch) = branch {
        job.branch = branch;
    }
    state.db.log_operation(
        "appstore",
        kind.action(),
        kind.mode(),
        &job.actor,
        &job.ip,
        "started",
    );
    sync::spawn(state, job);

    ok_value(json!({ "id": task_id, "status": "running" }))
}

/// The administrator verifies the checksum against the trusted offline source.
/// Package hooks have the same privileges as a configured Git checkout.
pub(super) async fn import_store(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    archive: axum::body::Bytes,
) -> ApiResult {
    let digest = headers
        .get("x-archive-sha256")
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    if !archive.starts_with(&[0x1f, 0x8b])
        || !digest.eq_ignore_ascii_case(&crate::auth::sha256_hex(&archive))
    {
        return Err(ApiError::bad_request(
            "expected store.tar.gz and its SHA-256 checksum",
        ));
    }
    let ip = client_ip(&headers);
    let Some(mut job) = sync::queue_sync(&state.db, SyncKind::Offline, &user.username, &ip)? else {
        return Err(ApiError::conflict(
            "another app store synchronization task is already running",
        ));
    };
    let task_id = job.task_id;
    state.db.log_operation(
        "appstore",
        job.kind.action(),
        digest,
        &user.username,
        &ip,
        "started",
    );
    job.archive = Some(archive);
    sync::spawn(state, job);
    ok_value(json!({ "id": task_id, "status": "running" }))
}

/// Resource limits and occupied host ports for Compose installations.
pub async fn host_limits(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    const MIB: u64 = 1024 * 1024;
    let listening_tcp_ports = tokio::task::spawn_blocking(crate::host::ports::listening_tcp_ports)
        .await
        .map_err(anyhow::Error::from)?;
    let snap = state.telemetry.snapshot();
    let cpu_cores = snap.cpu.cores.max(1);
    let memory_bytes = snap.memory.total;
    let memory_mb = (memory_bytes as f64 / MIB as f64 * 100.0).round() / 100.0;
    let host_ip = state.resolved_host_ip(&snap.host);
    let root_dir = state.layout.root.to_string_lossy().replace('\\', "/");
    ok_value(json!({
        "distro": crate::host::distro::detect(),
        "cpu_cores": cpu_cores,
        "memory_bytes": memory_bytes,
        "memory_mb": memory_mb,
        "listening_tcp_ports": listening_tcp_ports,
        "root_dir": root_dir,
        "host_ip": host_ip,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GuideQuery {
    locale: String,
}

pub async fn app_guide(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    Query(query): Query<GuideQuery>,
    _: AuthUser,
) -> ApiResult {
    let guide = super::read_catalog(move || {
        state
            .catalog
            .app_guide(&id, &query.locale)
            .ok_or_else(|| ApiError::not_found("application not found"))
    })
    .await?;
    ok_json(guide)
}

pub async fn compose_template(
    State(state): State<AppState>,
    Path((_entrance, id, version)): Path<(String, String, String)>,
    _: AdminUser,
) -> ApiResult {
    let template = super::read_catalog(move || {
        state
            .catalog
            .compose_template(&id, &version)?
            .ok_or_else(|| ApiError::not_found("Compose release not found"))
    })
    .await?;
    ok_json(template)
}

pub async fn get_installed_config(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    use crate::catalog::instances::snapshots;
    let db = state.db.clone();
    let data = super::read_catalog(move || {
        let Some(cfg) = state.catalog.load_installed_config(install_id)? else {
            return Err(ApiError::not_found("installed instance not found"));
        };
        let mut data = serde_json::to_value(&cfg)?;
        match snapshots::compose_view(&state, &cfg) {
            Ok(view) => {
                data["config_revision"] = json!(view.revision);
                // A missing or unreadable checkout must not disable offline management.
                if !view.pinned
                    && let Ok(Some(update)) = state.catalog.recipe_update(&cfg)
                {
                    data["recipe_update"] = serde_json::to_value(update)?;
                }
                if let Some(yaml) = view.external {
                    data["compose_changed"] = json!(true);
                    data["advanced"]["edit_compose"] = json!(true);
                    data["docker_compose"] = json!(yaml);
                }
            }
            Err(e) => data["config_error"] = json!(e.to_string()),
        }
        Ok(data)
    })
    .await;
    db.log_operation(
        "app",
        "config.read",
        &install_id.to_string(),
        &user.username,
        &client_ip(&headers),
        if data.is_ok() { "success" } else { "failed" },
    );
    super::history::private_json(data?)
}
