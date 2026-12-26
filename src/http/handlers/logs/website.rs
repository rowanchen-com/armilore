//! Website Logs: Nginx access & error log viewer, tail, and truncate handlers.

use super::common::{default_tail, read_log_tail, truncate_regular_file};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::nginx::{Deployment, NginxPaths};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue};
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
    if site_id == 0 {
        return logs_dir.join(format!("{kind}.log"));
    }
    logs_dir.join(format!("site-{site_id}.{kind}.log"))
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
    let logs_dir = NginxPaths::from_root(&state.layout.root).logs;

    // Release the shared panel connection before doing filesystem I/O.
    let sites = state.db.with_conn(|c| {
        let mut stmt =
            c.prepare("SELECT id, primary_domain, spec_json FROM websites ORDER BY id ASC")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut dirs = std::collections::HashMap::new();
    for (id, _, raw) in &sites {
        let spec: Value =
            serde_json::from_str(raw).map_err(|e| ApiError::internal(e.to_string()))?;
        let deployment = Deployment::from_spec(&spec)?;
        if state.full_host_access || deployment == Deployment::Standalone {
            dirs.insert(*id, deployment.paths(&state)?.logs);
        }
    }
    let (mut targets, dirs) = tokio::task::spawn_blocking(move || {
        let items = sites
            .into_iter()
            .filter_map(|(id, domain, _)| {
                let directory = dirs.get(&id)?;
                let size = |kind: &str| {
                    std::fs::symlink_metadata(resolve_website_log_path(directory, id, kind))
                        .ok()
                        .filter(|m| m.is_file())
                        .map_or(0, |m| m.len())
                };
                Some(WebsiteLogTarget {
                    id,
                    domain,
                    access_size: size("access"),
                    error_size: size("error"),
                })
            })
            .collect::<Vec<_>>();
        (items, dirs)
    })
    .await
    .map_err(|err| ApiError::internal(err.to_string()))?;

    // Include global Nginx access/error logs when present or when no sites exist yet.
    let global_access = std::fs::symlink_metadata(logs_dir.join("access.log"))
        .map(|m| m.len())
        .unwrap_or(0);
    let global_error = std::fs::symlink_metadata(logs_dir.join("error.log"))
        .map(|m| m.len())
        .unwrap_or(0);
    if global_access > 0 || global_error > 0 || targets.is_empty() || q.site_id == Some(0) {
        targets.push(WebsiteLogTarget {
            id: 0,
            domain: "Nginx Global".to_string(),
            access_size: global_access,
            error_size: global_error,
        });
    }

    let active_id = q
        .site_id
        .filter(|id| targets.iter().any(|t| t.id == *id))
        .unwrap_or_else(|| targets.first().map(|t| t.id).unwrap_or(0));

    let path = resolve_website_log_path(dirs.get(&active_id).unwrap_or(&logs_dir), active_id, kind);
    let (lines, size) = read_log_tail(&path, q.tail, &q.search).await?;

    let mut resp = ok_value(json!({
        "sites": targets,
        "site_id": active_id,
        "kind": kind,
        "lines": lines,
        "size": size,
        "path": path.to_string_lossy().replace('\\', "/")
    }))?;
    resp.headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(resp)
}

#[derive(Deserialize)]
pub struct ClearWebsiteLogQuery {
    site_id: i64,
    kind: String,
}

pub async fn clear_website_log(
    State(state): State<AppState>,
    Query(q): Query<ClearWebsiteLogQuery>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let kind = q.kind.trim();
    if !matches!(kind, "access" | "error") {
        return Err(ApiError::bad_request("kind must be access or error"));
    }
    let _guard = crate::sites::apply::lock().await;
    let logs_dir = if q.site_id == 0 {
        NginxPaths::from_root(&state.layout.root).logs
    } else {
        crate::sites::apply::fetch_site(&state, q.site_id)?
            .ok_or_else(|| ApiError::not_found("website no longer exists"))?
            .paths(&state)?
            .logs
    };
    let path = resolve_website_log_path(&logs_dir, q.site_id, kind);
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
