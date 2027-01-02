//! Website routes and shared deployment, revision and ownership checks.

pub(crate) mod batch;
mod configuration;
mod defaults;
mod details;
mod duplicate;
pub(crate) mod groups;
mod inventory;
mod ownership;
mod provision;
mod save;
mod targets;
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
        .route(
            "/websites/presets",
            get(rewrite_presets).put(configuration::save_preset),
        )
        .route("/websites/groups", get(groups::list).post(groups::save))
        .route("/websites/groups/{id}", delete(groups::remove))
        .route("/websites/batches", post(batch::start))
        .route("/websites/batches/review", post(batch::review))
        .route("/websites/batches/{id}", get(batch::report))
        .route("/websites/batches/{id}/retry", post(batch::retry))
        .route("/websites/engines", get(engines))
        .route("/websites/engines/{id}/{action}", post(engine_action))
        .route("/websites/php-runtimes", get(php_runtimes))
        .route("/websites/{id}/directories", get(targets::directories))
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
        .route(
            "/websites/default-pages",
            get(defaults::read_pages).put(defaults::save_page),
        )
        .route("/websites/{id}/remark", put(details::set_remark))
        .route("/websites/{id}/resources", get(details::resources))
        .route("/websites/{id}/permissions", post(details::repair))
        .route("/websites/{id}/favorite", put(set_favorite))
}

// Shared list ordering is independent of Nginx and the site's configuration revision.
async fn set_favorite(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(change): Json<SiteSwitch>,
) -> ApiResult {
    use rusqlite::OptionalExtension;

    let domain: Option<String> = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let domain = tx.query_row(
            "SELECT primary_domain FROM websites WHERE id=?1",
            [id],
            |row| row.get::<_, String>(0),
        ).optional()?;
        if domain.is_none() {
            return Ok(None);
        }
        if change.enabled {
            tx.execute(
                "INSERT INTO settings(key,value,updated_at) VALUES ('website.favorite.'||?1,'1',unixepoch())
                 ON CONFLICT(key) DO NOTHING",
                [id],
            )?;
        } else {
            tx.execute("DELETE FROM settings WHERE key='website.favorite.'||?1", [id])?;
        }
        tx.commit()?;
        Ok(domain)
    })?;
    let domain = domain.ok_or_else(|| ApiError::not_found("website not found"))?;
    state.db.log_operation(
        "website",
        if change.enabled {
            "website.favorite"
        } else {
            "website.unfavorite"
        },
        &domain,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"id":id,"favorite":change.enabled}))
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
    let dir = crate::catalog::web::shared_site_dir(state)?;
    site_root(&dir, domain, spec["root"].as_str())
}

fn site_root(
    dir: &std::path::Path,
    domain: &str,
    root: Option<&str>,
) -> anyhow::Result<std::path::PathBuf> {
    let path = nginx::resolve_docroot(root, &dir.join(crate::sites::nginx::site_folder(domain)))?;
    anyhow::ensure!(
        path.starts_with(dir) && path != dir,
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
#[derive(Deserialize)]
struct DeleteRequest {
    revision: i64,
    #[serde(default)]
    delete_files: bool,
    #[serde(default)]
    delete_database: bool,
    #[serde(default)]
    force: bool,
}

async fn delete_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(request): Query<DeleteRequest>,
) -> ApiResult {
    finish_site_change(async move {
        let site = SiteRevision {
            revision: request.revision,
        }
        .read(&state, id)?;
        ownership::ensure_no_children(&state, id).map_err(|e| ApiError::conflict(e.to_string()))?;
        let _schedules = crate::ops::lock_resource("schedules").await;
        if !request.force && !details::plans(&state, &site)?.is_empty() {
            return Err(ApiError::conflict(
                "review dependent backup schedules before deleting this website",
            ));
        }
        let removal = if request.delete_database {
            Some(
                crate::backups::Removal::from_website(&state, &site)
                    .await
                    .map_err(|e| ApiError::conflict(e.to_string()))?,
            )
        } else {
            None
        };
        let staged = if request.delete_files {
            details::stage_directory(&state, &site)
                .map_err(|err| ApiError::bad_request(err.to_string()))?
        } else {
            None
        };
        if let Err(mut message) = apply::remove_site(&state, &site).await {
            if let Some((root, temporary)) = &staged
                && let Err(err) = crate::ops::rename_exclusive(temporary, root)
            {
                message.push_str(&format!(
                    "; restore {} to {}: {err}",
                    temporary.display(),
                    root.display()
                ));
            }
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
        let mut response = json!({"deleted": id});
        if let Some(removal) = removal {
            let job = crate::backups::jobs::Job::RemoveDatabase(Box::new(removal));
            match job.submit(state.clone(), user.username.clone(), client_ip(&headers)) {
                Ok(task) => response["database_task_id"] = json!(task),
                Err(e) => response["database_error"] = json!(e.to_string()),
            }
        }
        if let Some((_, temporary)) = staged {
            let path = temporary.clone();
            let cleanup = tokio::task::spawn_blocking(move || std::fs::remove_dir_all(path)).await;
            let error = match cleanup {
                Ok(Ok(())) => None,
                Ok(Err(e)) => Some(e.to_string()),
                Err(e) => Some(e.to_string()),
            };
            state.db.log_operation(
                "website",
                "delete_files",
                &site.primary_domain,
                &user.username,
                &client_ip(&headers),
                if error.is_some() { "failed" } else { "success" },
            );
            if let Some(err) = error {
                response["cleanup_error"] = json!(format!("{}: {err}", temporary.display()));
            }
        }
        ok_value(response)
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

async fn engine_action(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Path((_, id, action)): Path<(String, i64, String)>,
) -> ApiResult {
    if !matches!(action.as_str(), "start" | "stop" | "restart" | "reload") {
        return Err(ApiError::bad_request("unsupported engine operation"));
    }
    let result = crate::sites::engine::control(&state, id, &action).await;
    state.db.log_operation(
        "website",
        &action,
        &format!("engine#{id}"),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    result?;
    ok_value(json!({"id":id,"action":action}))
}
