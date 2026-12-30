//! Redirect inspection, maintenance and expiry policy changes.
use super::{SiteRevision, apply_outcome, finish_site_change};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::{apply, maintenance::Maintenance, redirects};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RedirectCheck {
    revision: i64,
    redirects: Vec<redirects::Redirect>,
    host: String,
    uri: String,
    missing: bool,
}

/// Inspect draft rules against the saved domain bindings without requesting a URL
/// or touching the running web server.
pub async fn check_redirects(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
    Json(mut draft): Json<RedirectCheck>,
) -> ApiResult {
    let site = SiteRevision {
        revision: draft.revision,
    }
    .read(&state, id)?;
    let domain = &site.primary_domain;
    let aliases: Vec<String> = site
        .spec
        .get("aliases")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_default();
    redirects::validate(&mut draft.redirects, domain, &aliases)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let hops = redirects::inspect(
        &draft.redirects,
        domain,
        &aliases,
        &draft.host,
        &draft.uri,
        draft.missing,
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let mut snippet = String::new();
    redirects::render(&mut snippet, &draft.redirects, domain, &aliases);
    ok_value(json!({ "hops": hops, "snippet": snippet }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CacheRefresh {
    revision: i64,
    config_revision: String,
}

pub(super) async fn refresh_page_cache(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(change): Json<CacheRefresh>,
) -> ApiResult {
    finish_site_change(async move {
        let site = SiteRevision {
            revision: change.revision,
        }
        .read(&state, id)?;
        let result = apply::refresh_page_cache(&state, &site, change.config_revision).await;
        state.db.log_operation(
            "website",
            "page_cache_refresh",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        ok_value(apply_outcome(
            id,
            None,
            Ok(result.map_err(ApiError::bad_request)?),
        ))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MaintenanceChange {
    revision: i64,
    config_revision: String,
    plan_revision: Option<String>,
    maintenance: Maintenance,
}

/// Update just the maintenance policy. Do not round-trip the website's other
/// settings, credentials or database binding through the browser.
pub async fn set_maintenance(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(mut change): Json<MaintenanceChange>,
) -> ApiResult {
    finish_site_change(async move {
        let mut site = SiteRevision {
            revision: change.revision,
        }
        .read(&state, id)?;
        let view = apply::inspect_config(&state, &site).map_err(ApiError::bad_request)?;
        if !view.managed || view.revision != change.config_revision {
            return Err(ApiError::bad_request(
                "maintenance requires an unchanged managed configuration",
            ));
        }
        change
            .maintenance
            .validate()
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let action = match (site.in_maintenance(), change.maintenance.enabled) {
            (false, true) => "maintenance_start",
            (true, false) => "maintenance_end",
            _ => "maintenance_update",
        };
        site.spec["maintenance"] = json!(change.maintenance);
        let report = apply::apply_website_change(
            &state,
            &site,
            Some(apply::ExpectedConfig {
                revision: change.config_revision,
                plan: change.plan_revision,
            }),
        )
        .await;
        state.db.log_operation(
            "website",
            action,
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            if report.is_ok() { "success" } else { "failed" },
        );
        ok_value(apply_outcome(id, None, report))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExpiryChange {
    revision: i64,
    expires_at: i64,
}

/// The reminder never stops traffic or writes an Nginx config. Zero clears it.
pub async fn set_expiry(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(change): Json<ExpiryChange>,
) -> ApiResult {
    if !(0..=253402300799).contains(&change.expires_at) {
        return Err(ApiError::bad_request("invalid website expiry time"));
    }
    let _guard = apply::lock().await;
    let changed = state.db.with_conn(|c| {
        Ok(c.execute(
            "UPDATE websites SET expires_at=?1,revision=revision+1,updated_at=unixepoch()
          WHERE id=?2 AND revision=?3",
            rusqlite::params![change.expires_at, id, change.revision],
        )?)
    })?;
    if changed != 1 {
        return Err(ApiError {
            status: axum::http::StatusCode::CONFLICT,
            message: "website changed, refresh before saving".into(),
        });
    }
    state.db.log_operation(
        "website",
        "expiry",
        &format!("#{id} · {}", change.expires_at),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"expires_at":change.expires_at}))
}
