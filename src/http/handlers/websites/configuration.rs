//! Render, edit and roll back the server configuration for a website.
use super::finish_site_change;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::sites::apply;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub(super) async fn preview_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    if !site.custom_config.is_empty() && !user.is_admin() {
        return Err(ApiError::forbidden(
            "manual configuration requires an administrator",
        ));
    }
    let config = apply::render(&state, &site).map_err(ApiError::bad_request)?;
    ok_value(json!({ "provider": site.provider, "config": config }))
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Rewrite {
    name: String,
    kind: String,
    snippet: String,
}

fn templates(state: &AppState, id: i64) -> anyhow::Result<Vec<Rewrite>> {
    let raw = state.db.get_setting(&format!("website.rewrites.{id}"))?;
    Ok(serde_json::from_str(raw.as_deref().unwrap_or("[]"))?)
}

pub(super) async fn rewrite_presets(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    let mut list = crate::sites::presets::list_rewrite_presets();
    if user.is_admin() {
        for r in templates(&state, user.id)? {
            list.push(json!({"id":format!("custom:{}",r.name),"name":r.name,"kind":r.kind,"snippet":r.snippet}));
        }
    }
    ok_json(list)
}

/// Save a private recipe. Websites store a copy and survive edits or deletion.
pub(super) async fn save_preset(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(mut input): Json<Rewrite>,
) -> ApiResult {
    input.name = input.name.trim().to_owned();
    if input.name.is_empty()
        || input.name.chars().count() > 64
        || input.name.chars().any(char::is_control)
        || !matches!(input.kind.as_str(), "static" | "php")
    {
        return Err(ApiError::bad_request("invalid rewrite preset"));
    }
    if !input.snippet.is_empty() {
        crate::sites::presets::validate_rewrite(&input.snippet)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    let key = format!("website.rewrites.{}", user.id);
    let _guard = crate::ops::lock_resource(&key).await;
    let mut rows = templates(&state, user.id)?;
    rows.retain(|p| p.name != input.name || p.kind != input.kind);
    let name = input.name.clone();
    if !input.snippet.is_empty() {
        rows.push(input)
    }
    if rows.len() > 64 {
        return Err(ApiError::bad_request("rewrite preset limit reached"));
    }
    state.db.set_setting(&key, &serde_json::to_string(&rows)?)?;
    state.db.log_operation(
        "website",
        "rewrite_preset",
        &name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"saved":true}))
}

#[derive(Deserialize)]
pub(super) struct RawConfigQuery {
    #[serde(default)]
    previous: bool,
}

pub(super) async fn get_raw_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(query): Query<RawConfigQuery>,
    _: AdminUser,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let view = apply::inspect_config(&state, &site).map_err(ApiError::bad_request)?;
    let revision = view.revision;
    if query.previous {
        let previous = crate::sites::workbench::read_snapshot(&state, &site)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let project = if site.site_type == "proxy" {
            let generated = apply::render_managed(&state, &site).map_err(ApiError::bad_request)?;
            let restored = site
                .raw_candidate(&state, &generated, &previous)
                .map_err(ApiError::bad_request)?;
            restored.spec.get("project").cloned()
        } else {
            None
        };
        return ok_value(json!({
            "revision": revision,
            "site_revision": site.revision,
            "previous_revision": crate::auth::sha256_hex(&previous),
            "project":project,
            "content": previous
        }));
    }
    ok_value(json!({
        "id": id,
        "path": view.path,
        "revision":revision,
        "site_revision":site.revision,"custom_config":!site.custom_config.is_empty(),
        "maintenance_ready":view.managed,
        "cache_refreshable":view.cache_refreshable,
        "content": view.content,
        "has_rollback": crate::sites::workbench::has_rollback_snapshot(&state, site.id)
    }))
}

#[derive(Deserialize)]
pub(super) struct SaveRawConfigRequest {
    site_revision: i64,
    revision: String,
    content: String,
}

pub(super) async fn save_raw_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveRawConfigRequest>,
) -> ApiResult {
    let guard = crate::ops::lock_resource("system").await;
    finish_site_change(async move {
        let _guard = guard;
        let site = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        if site.revision != req.site_revision {
            return Err(ApiError::bad_request("website changed; reopen the editor"));
        }
        let res =
            crate::sites::workbench::save_raw_config(&state, &site, &req.content, &req.revision)
                .await;
        state.db.log_operation(
            "website",
            "save",
            &format!("{}:raw_config", site.primary_domain),
            &user.username,
            &client_ip(&headers),
            if res.is_ok() { "success" } else { "failed" },
        );
        let config_path = res.map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "saved": true, "config_path": config_path }))
    })
    .await
}

#[derive(Deserialize)]
pub(super) struct RollbackRequest {
    site_revision: i64,
    revision: String,
    previous_revision: String,
}

pub(super) async fn rollback_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RollbackRequest>,
) -> ApiResult {
    let guard = crate::ops::lock_resource("system").await;
    finish_site_change(async move {
        let _guard = guard;
        let site = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        if site.revision != req.site_revision {
            return Err(ApiError::bad_request("website changed; reopen the editor"));
        }
        let res = crate::sites::workbench::rollback_raw_config(
            &state,
            &site,
            &req.revision,
            &req.previous_revision,
        )
        .await;
        state.db.log_operation(
            "website",
            "revert",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            if res.is_ok() { "success" } else { "failed" },
        );
        let config_path = res.map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "rolled_back": true, "config_path": config_path }))
    })
    .await
}
