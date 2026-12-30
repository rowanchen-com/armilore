//! First deployment only. SQL credentials never become part of the persisted site.
use crate::http::error::ApiError;
pub(super) use crate::http::handlers::databases::remote::Provision as SiteDatabase;
use crate::sites::apply::{self, Site};
use crate::state::AppState;
use jiff::Timestamp;
use rusqlite::params;
use serde_json::json;

pub(super) fn reserve(state: &AppState, site: &Site, enabled: bool) -> anyhow::Result<i64> {
    let spec = serde_json::to_string(&site.spec)?;
    state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO websites (name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at, group_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)",
            params![
                site.name,
                site.primary_domain,
                site.provider,
                site.site_type,
                enabled,
                site.remark,
                spec,
                Timestamp::now().as_second(),
                site.group_id,
            ],
        )?;
        Ok(c.last_insert_rowid())
    })
}

/// Called with the website lock held. Profile edits and deletion take that lock too.
/// Once CREATE succeeds, keep the binding even when a grant or Nginx reload fails.
/// A retry is a normal site edit and can never issue CREATE a second time.
pub(super) async fn reserve_new(
    state: &AppState,
    site: &mut Site,
    request: Option<SiteDatabase>,
    actor: &str,
    ip: &str,
) -> Result<Option<String>, ApiError> {
    apply::check_before_provision(state, site)
        .await
        .map_err(ApiError::bad_request)?;
    let Some(mut request) = request else {
        // Do not reserve a domain for a project that cannot serve it.
        // After reservation a failed reload leaves a disabled, editable site.
        let project = site.check_project().await.map_err(ApiError::bad_request)?;
        site.id = reserve(state, site, site.enabled && project.is_none())?;
        return Ok(None);
    };
    let db = request.database;
    let name = db
        .create(state, actor, ip, request.account.as_mut())
        .await?;
    site.spec["database"] = json!({"profile":db.profile(),"name":name});
    // Only the successful publication transaction enables the new site.
    site.id = reserve(state, site, false).map_err(|err| {
        ApiError::internal(format!(
            "database {}:{name} created but site save failed: {err}. Select the existing database on retry.",
            db.profile()
        ))
    })?;
    if let Some(account) = request.account
        && let Err(err) = db.create_account(state, actor, ip, &account).await
    {
        let reason = format!(
            "database {name} retained; check account {} and its grants before enabling the site: {}",
            account.username.trim(),
            err.message
        );
        apply::record_error(state, site.id, &reason)?;
        return Ok(Some(reason));
    }
    Ok(None)
}
