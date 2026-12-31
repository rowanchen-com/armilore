//! Website metadata changes do not require a web server reload.
use super::{SiteRevision, apply, document_root, finish_site_change, ownership};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::{ops, state::AppState};
use anyhow::{Result, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::Deserialize;
use serde_json::json;
use std::path::PathBuf;

#[derive(Deserialize)]
pub(super) struct Remark {
    revision: i64,
    remark: String,
}

pub(super) async fn set_remark(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(change): Json<Remark>,
) -> ApiResult {
    if change.remark.chars().count() > 2000 {
        return Err(ApiError::bad_request("remark is too long"));
    }
    finish_site_change(async move {
        let site = SiteRevision { revision: change.revision }.read(&state,id)?;
        let count = state.db.with_conn(|c| Ok(c.execute(
            "UPDATE websites SET remark=?1, revision=revision+1, updated_at=unixepoch() WHERE id=?2 AND revision=?3",
            rusqlite::params![change.remark,id,change.revision],
        )?))?;
        if count != 1 {
            return Err(ApiError::conflict("website changed; refresh the list"));
        }
        state.db.log_operation("website","remark",&site.primary_domain,&user.username,&client_ip(&headers),"success");
        ok_value(json!({"id":id}))
    }).await
}

/// Keep the original directory intact until Nginx and the metadata deletion succeed.
/// Only a site with an exclusive top-level directory can opt in to removal.
pub(super) fn stage_directory(
    state: &AppState,
    site: &apply::Site,
) -> Result<Option<(PathBuf, PathBuf)>> {
    ensure!(
        crate::sites::nginx::uses_directory(&site.site_type, site.spec["root"].as_str())
            && site.spec["subsite_parent_id"].is_null(),
        "no independent website directory"
    );
    let root = document_root(state, &site.primary_domain, &site.spec)?;
    let paths = &state.layout;
    ensure!(
        root.parent() == Some(paths.sites_dir.as_path()) && !root.is_symlink(),
        "only top-level site directories can be deleted"
    );
    if !root.try_exists()? {
        return Ok(None);
    }
    ensure!(
        root.is_dir() && root.canonicalize()? == root,
        "invalid website directory"
    );
    ensure!(
        ownership::Owners::load(state, Some(site.id))?
            .directory(&root)
            .is_none(),
        "website directory is shared"
    );
    ops::mounts::verify(
        &root,
        false,
        &[
            paths.root.join("panel"),
            paths.server_dir.clone(),
            paths.backup_dir.clone(),
            paths.docker_dir.clone(),
        ],
    )?;
    let temporary = paths
        .sites_dir
        .join(format!(".removing-{}-{}", site.id, uuid::Uuid::new_v4()));
    ops::rename_exclusive(&root, &temporary)?;
    Ok(Some((root, temporary)))
}
