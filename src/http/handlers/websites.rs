//! Websites: list, create or update, enable or disable, apply, preview and delete. Every
//! change is applied to Nginx at once, under one process-wide lock.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::sites::apply::{self, ApplyReport};
use crate::sites::nginx;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

pub async fn list_websites(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT w.id, w.name, w.primary_domain, w.provider, w.site_type, w.enabled,
                    w.remark, w.spec_json, w.created_at, w.updated_at,
                    COALESCE(a.status, 'draft'), COALESCE(a.config_path, ''),
                    COALESCE(a.last_error, ''), COALESCE(a.applied_at, 0)
             FROM websites w
             LEFT JOIN website_applications a ON a.website_id = w.id
             ORDER BY w.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let spec_raw: String = r.get(7)?;
            let spec: Value = serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({}));
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "primary_domain": r.get::<_, String>(2)?,
                "provider": r.get::<_, String>(3)?,
                "site_type": r.get::<_, String>(4)?,
                "enabled": r.get::<_, i64>(5)? != 0,
                "remark": r.get::<_, String>(6)?,
                "spec": spec,
                "created_at": r.get::<_, i64>(8)?,
                "updated_at": r.get::<_, i64>(9)?,
                "apply_status": r.get::<_, String>(10)?,
                "config_path": r.get::<_, String>(11)?,
                "apply_error": r.get::<_, String>(12)?,
                "applied_at": r.get::<_, i64>(13)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveWebsiteRequest {
    id: Option<i64>,
    name: String,
    primary_domain: String,
    #[serde(default = "default_provider")]
    provider: String,
    #[serde(default = "default_site_type")]
    site_type: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    remark: String,
    #[serde(default)]
    spec: Value,
}

fn default_provider() -> String {
    "nginx".into()
}
fn default_site_type() -> String {
    "static".into()
}
fn default_true() -> bool {
    true
}

/// Creates the site, or updates it when `id` is set, then applies it. An apply failure still
/// answers 200: the site is saved and the response carries the error.
pub async fn save_website(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveWebsiteRequest>,
) -> ApiResult {
    let _guard = apply::lock().await;
    let domain = nginx::normalize_domain(&req.primary_domain)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider != "nginx" {
        return Err(ApiError::bad_request(
            "only the nginx provider is supported",
        ));
    }
    let site_type = nginx::normalize_site_type(&req.site_type)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let spec = if req.spec.is_null() {
        json!({})
    } else if req.spec.is_object() {
        req.spec
    } else {
        return Err(ApiError::bad_request("spec must be an object"));
    };
    let default_docroot = state.layout.sites_dir.join(&domain);
    if site_type == "proxy" {
        let upstream = spec
            .get("proxy_pass")
            .and_then(Value::as_str)
            .unwrap_or("http://127.0.0.1:3000");
        nginx::normalize_upstream(upstream)
            .map_err(|err| ApiError::bad_request(err.to_string()))?;
    } else if let Some(root) = spec.get("root").and_then(Value::as_str) {
        let resolved = nginx::resolve_docroot(Some(root), &default_docroot)
            .map_err(|err| ApiError::bad_request(err.to_string()))?;
        if !resolved.starts_with(&state.layout.sites_dir) || resolved == state.layout.sites_dir {
            return Err(ApiError::bad_request(
                "site root must be inside the panel sites directory",
            ));
        }
    }
    let name = if req.name.trim().is_empty() {
        domain.clone()
    } else {
        req.name.trim().to_string()
    };
    if name.chars().count() > 100 {
        return Err(ApiError::bad_request("name is too long"));
    }
    if req.remark.chars().count() > 2000 {
        return Err(ApiError::bad_request("remark is too long"));
    }
    let spec_json =
        serde_json::to_string(&spec).map_err(|err| ApiError::bad_request(err.to_string()))?;
    let now = Utc::now().timestamp();

    if let Some(id) = req.id {
        let exists: bool = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM websites WHERE id = ?1)",
                [id],
                |r| r.get(0),
            )?)
        })?;
        if !exists {
            return Err(ApiError::not_found("website not found"));
        }
    }
    let conflict: Option<i64> = state.db.with_conn(|c| {
        let mut stmt =
            c.prepare("SELECT id FROM websites WHERE primary_domain = ?1 AND id <> ?2 LIMIT 1")?;
        let mut rows = stmt.query(params![&domain, req.id.unwrap_or(-1)])?;
        if let Some(r) = rows.next()? {
            Ok(Some(r.get(0)?))
        } else {
            Ok(None)
        }
    })?;
    if conflict.is_some() {
        return Err(ApiError::bad_request("primary_domain is already in use"));
    }

    let id = state.db.with_conn(|c| {
        if let Some(id) = req.id {
            c.execute(
                "UPDATE websites SET name=?1, primary_domain=?2, provider=?3, site_type=?4, enabled=?5, remark=?6, spec_json=?7, updated_at=?8 WHERE id=?9",
                params![name, domain, provider, site_type, if req.enabled { 1 } else { 0 }, req.remark, spec_json, now, id],
            )?;
            Ok(id)
        } else {
            c.execute(
                "INSERT INTO websites (name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![name, domain, provider, site_type, if req.enabled { 1 } else { 0 }, req.remark, spec_json, now],
            )?;
            Ok(c.last_insert_rowid())
        }
    })?;

    if let Err(err) = apply::mark_application(&state, id, "draft", "", "", None) {
        tracing::error!("mark website {id} draft: {err}");
    }
    let site = apply::fetch_site(&state, id)?
        .ok_or_else(|| ApiError::internal("saved website could not be loaded"))?;
    let report = apply::apply_site(&state, &site).await;
    let ip = client_ip(&headers);
    state.db.log_operation(
        "website",
        "save",
        &site.primary_domain,
        &user.username,
        &ip,
        "success",
    );
    state.db.log_operation(
        "website",
        "apply",
        &site.primary_domain,
        &user.username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    ok_value(apply_outcome(id, None, report))
}

/// Flips `enabled` and applies. Like a save, an apply failure still answers 200.
pub async fn toggle_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let enabled = !site.enabled;
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE websites SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![if enabled { 1 } else { 0 }, now, id],
        )?;
        Ok(())
    })?;
    let updated = apply::fetch_site(&state, id)?
        .ok_or_else(|| ApiError::internal("website disappeared while toggling"))?;
    let report = apply::apply_site(&state, &updated).await;
    let ip = client_ip(&headers);
    let status = if report.is_ok() { "success" } else { "failed" };
    state.db.log_operation(
        "website",
        "toggle",
        &updated.primary_domain,
        &user.username,
        &ip,
        status,
    );
    state.db.log_operation(
        "website",
        "apply",
        &updated.primary_domain,
        &user.username,
        &ip,
        status,
    );
    ok_value(apply_outcome(id, Some(enabled), report))
}

/// Re-applies the stored site. Unlike save and toggle, a failure answers 400.
pub async fn apply_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let report = apply::apply_site(&state, &site).await;
    let ip = client_ip(&headers);
    state.db.log_operation(
        "website",
        "apply",
        &site.primary_domain,
        &user.username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    match report {
        Ok(r) => ok_value(json!({
            "id": id,
            "applied": true,
            "apply_status": "applied",
            "apply_error": "",
            "config_path": r.config_path,
            "applied_at": r.applied_at
        })),
        Err(err) => Err(ApiError::bad_request(err)),
    }
}

/// Removes the site's Nginx files first; the database rows go only once that succeeded.
pub async fn delete_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    if let Err(message) = apply::remove_site(&state, &site).await {
        state.db.log_operation(
            "website",
            "delete",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            "failed",
        );
        return Err(ApiError::bad_request(message));
    }
    state.db.with_conn(|c| {
        c.execute(
            "DELETE FROM website_applications WHERE website_id = ?1",
            [id],
        )?;
        c.execute("DELETE FROM websites WHERE id = ?1", [id])?;
        Ok(())
    })?;
    state.db.log_operation(
        "website",
        "delete",
        &site.primary_domain,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}

pub async fn preview_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AuthUser,
) -> ApiResult {
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let config = apply::render(&state, &site).map_err(ApiError::bad_request)?;
    ok_value(json!({ "provider": site.provider, "config": config }))
}

/// The body of a save or toggle response. `enabled` is only reported by toggle.
fn apply_outcome(id: i64, enabled: Option<bool>, report: Result<ApplyReport, String>) -> Value {
    let mut body = match report {
        Ok(r) => json!({
            "id": id,
            "applied": true,
            "apply_status": "applied",
            "apply_error": "",
            "config_path": r.config_path,
            "applied_at": r.applied_at
        }),
        Err(err) => json!({
            "id": id,
            "applied": false,
            "apply_status": "error",
            "apply_error": err,
            "config_path": "",
            "applied_at": 0
        }),
    };
    if let Some(enabled) = enabled {
        body["enabled"] = json!(enabled);
    }
    body
}
