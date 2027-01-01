//! Website Logs: Nginx access & error log viewer, tail, and truncate handlers.

use super::common::{
    LogTail, default_tail, download_log, read_log_tail, tail_response, truncate_regular_file,
};
use crate::http::download::Download;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
pub struct WebsiteLogQuery {
    #[serde(default)]
    site_id: Option<i64>,
    #[serde(default = "default_site_log_kind")]
    kind: String,
    #[serde(default)]
    search: String,
    #[serde(default = "default_tail")]
    tail: usize,
    revision: Option<String>,
}

fn default_site_log_kind() -> String {
    "access".to_string()
}

#[derive(Serialize)]
struct WebsiteLogTarget {
    id: i64,
    domain: String,
    access_size: u64,
    error_size: u64,
}

fn resolve_website_log_path(logs_dir: &Path, site_id: i64, kind: &str) -> PathBuf {
    if site_id <= 0 {
        return logs_dir.join(format!("{kind}.log"));
    }
    logs_dir.join(format!("site-{site_id}.{kind}.log"))
}

type LogTargets = (
    Vec<WebsiteLogTarget>,
    std::collections::HashMap<i64, PathBuf>,
);

/// Website IDs are positive. Pin global log targets to the negative install
/// ID, so a second installation or a reinstall cannot redirect a clear action.
fn log_targets(state: &AppState) -> anyhow::Result<LogTargets> {
    let sites = state.db.with_conn(|c| {
        let mut stmt =
            c.prepare("SELECT id, primary_domain, spec_json, provider FROM websites ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut targets = Vec::new();
    let mut dirs = std::collections::HashMap::new();
    let mut add = |id, domain, directory: PathBuf| {
        let size = |kind: &str| {
            std::fs::symlink_metadata(resolve_website_log_path(&directory, id, kind))
                .ok()
                .filter(|m| m.is_file())
                .map_or(0, |m| m.len())
        };
        targets.push(WebsiteLogTarget {
            id,
            domain,
            access_size: size("access"),
            error_size: size("error"),
        });
        dirs.insert(id, directory);
    };
    let providers = crate::catalog::web::providers(state, None, None)?;
    for (id, domain, raw, provider) in sites {
        let Ok(spec) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if let Some(engine) = providers
            .iter()
            .find(|p| p.package == provider && spec["provider_install_id"].as_i64() == Some(p.id))
        {
            add(id, domain, engine.logs.clone());
        }
    }
    for engine in providers {
        add(-engine.id, engine.name, engine.logs);
    }
    Ok((targets, dirs))
}

pub async fn get_website_logs(
    State(state): State<AppState>,
    Query(q): Query<WebsiteLogQuery>,
    _: AdminUser,
) -> ApiResult {
    let kind = q.kind.trim();
    if !matches!(kind, "access" | "error") {
        return Err(ApiError::bad_request("kind must be access or error"));
    }
    let (targets, dirs) = tokio::task::spawn_blocking(move || log_targets(&state))
        .await
        .map_err(|err| ApiError::internal(err.to_string()))??;
    // A disappearing target must never switch a live tail to another site's log.
    let active_id = q
        .site_id
        .unwrap_or_else(|| targets.first().map_or(0, |t| t.id));

    let (path, tail) = if let Some(dir) = dirs.get(&active_id) {
        let path = resolve_website_log_path(dir, active_id, kind);
        let tail = read_log_tail(&path, q.tail, &q.search, q.revision.as_deref()).await?;
        (path, tail)
    } else {
        (PathBuf::new(), Some(LogTail::default()))
    };

    tail_response(
        tail,
        json!({
            "sites": targets,
            "site_id": active_id,
            "kind": kind,
            "path": path.to_string_lossy().replace('\\', "/")
        }),
    )
}

#[derive(Deserialize)]
pub struct WebsiteLogFile {
    site_id: i64,
    kind: String,
}

/// A pinned site and live polling only need one file, not a scan of every
/// site's access and error logs. The site identity always comes from the URL.
pub async fn website_logs(
    State(state): State<AppState>,
    axum::extract::Path((_entrance, id, kind)): axum::extract::Path<(String, i64, String)>,
    Query(q): Query<WebsiteLogQuery>,
    _: AdminUser,
) -> ApiResult {
    let target = WebsiteLogFile { site_id: id, kind };
    let path = selected_log_path(&state, &target).await?;
    let tail = read_log_tail(&path, q.tail, &q.search, q.revision.as_deref()).await?;
    tail_response(
        tail,
        json!({
            "site_id": id, "kind": target.kind,
            "path": path.to_string_lossy().replace('\\', "/")
        }),
    )
}

async fn selected_log_path(state: &AppState, q: &WebsiteLogFile) -> Result<PathBuf, ApiError> {
    let kind = q.kind.trim();
    if !matches!(kind, "access" | "error") {
        return Err(ApiError::bad_request("kind must be access or error"));
    }
    let logs_dir = if q.site_id < 0 {
        let id = q
            .site_id
            .checked_neg()
            .ok_or_else(|| ApiError::bad_request("invalid log target"))?;
        let snapshot = state.clone();
        tokio::task::spawn_blocking(move || crate::catalog::web::providers(&snapshot, None, None))
            .await
            .map_err(|err| ApiError::internal(err.to_string()))??
            .into_iter()
            .find(|engine| engine.id == id)
            .ok_or_else(|| ApiError::not_found("web server installation changed"))?
            .logs
    } else {
        crate::sites::apply::fetch_site(state, q.site_id)?
            .ok_or_else(|| ApiError::not_found("website no longer exists"))?
            .paths(state)?
            .logs
    };
    Ok(resolve_website_log_path(&logs_dir, q.site_id, kind))
}

pub async fn download_website_log(
    State(state): State<AppState>,
    Query(q): Query<WebsiteLogFile>,
    AdminUser(user): AdminUser,
    method: Method,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = crate::sites::apply::lock().await;
    let path = selected_log_path(&state, &q).await?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let target = format!("{} · {name}", q.site_id);
    let download = Download::new(&state.db, "logs", &target, user.username, method, headers);
    download_log(download, &path, &name).await
}

pub async fn clear_website_log(
    State(state): State<AppState>,
    Query(q): Query<WebsiteLogFile>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = crate::sites::apply::lock().await;
    let path = selected_log_path(&state, &q).await?;
    truncate_regular_file(&path).await?;
    state.db.log_operation(
        "logs",
        "clear_website",
        &path.file_name().unwrap_or_default().to_string_lossy(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "cleared": true }))
}
