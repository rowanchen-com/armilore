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

pub(super) fn plans(state: &AppState, site: &apply::Site) -> Result<Vec<serde_json::Value>> {
    state.db.with_conn(|c|{
        let mut stmt=c.prepare("SELECT s.id,s.name,s.enabled FROM schedules s WHERE s.action='object_backup'
            AND ((s.backup_scope='website' AND s.website_id=?1)
              OR EXISTS(SELECT 1 FROM schedule_site_targets t WHERE t.schedule_id=s.id AND (t.website_id=?1 OR t.group_id=?2)))
            ORDER BY s.name,s.id")?;
        let rows=stmt.query_map(rusqlite::params![site.id,site.group_id],|row|Ok(json!({
            "id":row.get::<_,i64>(0)?,"name":row.get::<_,String>(1)?,"enabled":row.get::<_,bool>(2)?
        })))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}

pub(super) async fn resources(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    ok_value(json!({"plans":plans(&state,&site)?,"revision":site.revision}))
}

pub(super) async fn repair(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SiteRevision>,
) -> ApiResult {
    finish_site_change(async move {
        let site = req.read(&state, id)?;
        if !matches!(site.site_type.as_str(), "static" | "php") {
            return Err(ApiError::bad_request("requires a local website directory"));
        }
        ownership::ensure_no_children(&state, id).map_err(|e| ApiError::conflict(e.to_string()))?;
        let paths = site.paths(&state)?;
        let dir = document_root(&state, &site.primary_domain, &site.spec)?;
        let gid = apply::worker_group(&paths)
            .await
            .map_err(ApiError::bad_request)?;
        let forbidden = [
            state.layout.root.join("panel"),
            state.layout.docker_dir.clone(),
            state.layout.backup_dir.clone(),
        ];
        let result = tokio::task::spawn_blocking(move || {
            ops::mounts::verify(&dir, false, &forbidden)?;
            let root = crate::sites::defaults::open_root(&paths.site_dir, &dir)?;
            let device = root.metadata()?.dev();
            let mut count = 0;
            allow_worker(root, gid, device, 0, &mut count)?;
            Ok::<_, anyhow::Error>(count)
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
        state.db.log_operation(
            "website",
            "repair_permissions",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        ok_value(json!({"count":result.map_err(|e|ApiError::bad_request(e.to_string()))?}))
    })
    .await
}

use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
fn allow_worker(
    file: std::fs::File,
    gid: u32,
    device: u64,
    depth: usize,
    count: &mut usize,
) -> Result<()> {
    use crate::sites::defaults::pinned;
    let info = file.metadata()?;
    ensure!(
        depth <= 64 && *count < 100_000 && info.dev() == device,
        "permission traversal limit reached"
    );
    ensure!(
        (info.is_dir() || info.is_file() && info.nlink() == 1) && info.mode() & 0o7000 == 0,
        "unsupported website entry"
    );
    *count += 1;
    let path = pinned(&file);
    if info.is_dir() {
        for item in std::fs::read_dir(&path)? {
            let item = item?;
            if item.file_name().as_encoded_bytes().starts_with(b".") {
                continue;
            }
            let ty = item.file_type()?;
            if !ty.is_file() && !ty.is_dir() {
                continue;
            }
            let child = std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(item.path())?;
            allow_worker(child, gid, device, depth + 1, count)?;
        }
    }
    // Preserve ownership and owner bits. Grant the actual web worker group
    // read/traverse permission, never group write or execute on ordinary files.
    let mode = (info.mode() & 0o707) | if info.is_dir() { 0o050 } else { 0o040 };
    file.set_permissions(std::fs::Permissions::from_mode(mode))?;
    std::os::unix::fs::chown(path, None, Some(gid))?;
    Ok(())
}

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
    let site_dir = site.paths(state)?.site_dir;
    ensure!(
        root.parent() == Some(site_dir.as_path()) && !root.is_symlink(),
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
            paths.backup_dir.clone(),
            paths.docker_dir.clone(),
        ],
    )?;
    let temporary = site_dir.join(format!(".removing-{}-{}", site.id, uuid::Uuid::new_v4()));
    ops::rename_exclusive(&root, &temporary)?;
    Ok(Some((root, temporary)))
}
