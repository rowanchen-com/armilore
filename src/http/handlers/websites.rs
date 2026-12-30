//! Website routes and shared deployment, revision and ownership checks.

pub(crate) mod batch;
mod configuration;
mod duplicate;
pub(crate) mod groups;
mod inventory;
mod ownership;
mod provision;
mod save;
mod traffic;

use configuration::{
    get_raw_config, preview_website, rewrite_presets, rollback_config, save_raw_config,
};
use duplicate::clone_website;
use inventory::{engines, list_websites, php_runtimes};
use ownership::check_site_conflicts;
use save::{review_website, save_website};
use traffic::{check_redirects, refresh_page_cache, set_expiry, set_maintenance};

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::apply::{self, ApplyReport};
use crate::sites::nginx;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post, put};

    axum::Router::new()
        .route("/websites", get(list_websites).post(save_website))
        .route("/websites/review", post(review_website))
        .route("/websites/presets", get(rewrite_presets))
        .route("/websites/groups", get(groups::list).post(groups::save))
        .route("/websites/groups/{id}", delete(groups::remove))
        .route("/websites/batches", post(batch::start))
        .route("/websites/batches/review", post(batch::review))
        .route("/websites/batches/{id}", get(batch::report))
        .route("/websites/batches/{id}/retry", post(batch::retry))
        .route("/websites/engines", get(engines))
        .route("/websites/php-runtimes", get(php_runtimes))
        .route("/websites/{id}/clone", post(clone_website))
        .route("/websites/{id}/redirects/check", post(check_redirects))
        .route("/websites/{id}/expiry", put(set_expiry))
        .route("/websites/{id}/maintenance", put(set_maintenance))
        .route(
            "/websites/{id}/page-cache/refresh",
            post(refresh_page_cache),
        )
        .route("/websites/{id}/toggle", post(toggle_website))
        .route("/websites/{id}/apply", post(apply_website))
        .route("/websites/{id}/preview", get(preview_website))
        .route(
            "/websites/{id}/raw-config",
            get(get_raw_config).put(save_raw_config),
        )
        .route("/websites/{id}/rollback", post(rollback_config))
        .route("/websites/{id}", delete(delete_website))
}

// Keep the lock and the compensating reload alive even if the client disconnects.
async fn finish_site_change(
    change: impl std::future::Future<Output = ApiResult> + Send + 'static,
) -> ApiResult {
    let guard = apply::lock().await;
    super::finish_change(async move {
        let _guard = guard;
        change.await
    })
    .await
}

fn document_root(
    state: &AppState,
    domain: &str,
    spec: &Value,
) -> anyhow::Result<std::path::PathBuf> {
    site_root(state, domain, spec["root"].as_str())
}

fn site_root(
    state: &AppState,
    domain: &str,
    root: Option<&str>,
) -> anyhow::Result<std::path::PathBuf> {
    let path = nginx::resolve_docroot(root, &state.layout.sites_dir.join(domain))?;
    anyhow::ensure!(
        path.starts_with(&state.layout.sites_dir) && path != state.layout.sites_dir,
        "site root must be inside the panel sites directory"
    );
    Ok(path)
}

#[derive(Deserialize)]
pub struct SiteRevision {
    revision: i64,
}
#[derive(Deserialize)]
pub struct SiteSwitch {
    enabled: bool,
}

impl SiteRevision {
    // Check under the website lock. A request may have waited for a deployment.
    fn read(&self, state: &AppState, id: i64) -> Result<apply::Site, ApiError> {
        let site = apply::fetch_site(state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        if site.revision != self.revision {
            return Err(ApiError::bad_request(
                "website changed; refresh before continuing",
            ));
        }
        Ok(site)
    }
}

pub async fn toggle_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(version): Query<SiteRevision>,
    Json(change): Json<SiteSwitch>,
) -> ApiResult {
    finish_site_change(async move {
        let mut updated = version.read(&state, id)?;
        let previous = updated.enabled;
        updated.enabled = change.enabled;
        let report = apply::apply_site(&state, &updated).await;
        let enabled = if report.is_ok() {
            updated.enabled
        } else {
            previous
        };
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
    })
    .await
}

/// Re-applies the stored site. Unlike save and toggle, a failure answers 400.
pub async fn apply_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(version): Query<SiteRevision>,
) -> ApiResult {
    finish_site_change(async move {
        let site = version.read(&state, id)?;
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
        let report = report.map_err(ApiError::bad_request)?;
        ok_value(apply_outcome(id, None, Ok(report)))
    })
    .await
}

/// Removes the site's Nginx files first; the database rows go only once that succeeded.
pub async fn delete_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(version): Query<SiteRevision>,
) -> ApiResult {
    finish_site_change(async move {
        let site = version.read(&state, id)?;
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
        state.db.log_operation(
            "website",
            "delete",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            "success",
        );
        ok_value(json!({ "deleted": id }))
    })
    .await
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
