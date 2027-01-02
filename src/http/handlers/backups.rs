//! Panel SQLite snapshots, integrity checks and version-pinned downloads.

pub mod import;
mod panel;
pub mod records;
pub mod targets;

use crate::backups::snapshots;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde_json::json;
use std::fs;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route("/backups/import", post(panel::import))
        .route("/backups/restore", post(panel::restore))
        .route("/backups/cloud", post(panel::cloud))
        .route("/backups/{name}/verify", post(verify_backup))
        .route("/backups/{name}/download", get(download_backup))
        .route("/backups/{name}", delete(delete_backup))
        .route("/backups", get(list_backups).post(create_backup))
        .route(
            "/backup-targets",
            get(targets::list_targets).post(targets::save_target),
        )
        .route("/backup-targets/{id}", delete(targets::delete_target))
        .route("/backup-targets/{id}/test", post(targets::test_target))
        .route("/backup-records/batch", post(records::backup_set))
        .route("/backup-records/import-app", post(import::app))
        .route(
            "/backup-records/compose-plan",
            get(records::compose_names).post(records::compose_plan),
        )
        .route(
            "/backup-records/directory-plan",
            post(records::directory_plan),
        )
        .route(
            "/backup-records",
            get(records::list_records).post(records::create_record),
        )
        .route("/backup-records/{id}/upload", post(records::retry_upload))
        .route(
            "/backup-records/{id}/verify-local",
            post(records::verify_local),
        )
        .route(
            "/backup-records/{id}/verify-remote",
            post(records::verify_remote),
        )
        .route(
            "/backup-records/{id}/release-local",
            post(records::release_local),
        )
        .route(
            "/backup-records/{id}/retrieve",
            post(records::retrieve_record),
        )
        .route("/backup-records/{id}/app-plan", get(records::app_plan))
        .route(
            "/backup-records/{id}/database-plan",
            get(records::database_plan),
        )
        .route(
            "/backup-records/{id}/instance-plan",
            post(records::instance_plan),
        )
        .route(
            "/backup-records/{id}/instance-restore",
            post(records::restore_instance),
        )
        .route(
            "/backup-records/{id}/restore",
            post(records::restore_record),
        )
        .route(
            "/backup-records/{id}/download",
            get(records::download_record),
        )
        .route("/backup-records/{id}", delete(records::delete_record))
        .route("/databases/ops/copy/plan", post(import::copy_plan))
        .route("/databases/ops/copy", post(import::copy_database))
        .route("/databases/ops/import/plan", post(import::plan))
        .route("/databases/ops/import", post(import::server))
        .route("/databases/ops/import/upload", post(import::upload))
        .route(
            "/databases/ops/import/upload/{id}/finish",
            post(import::finish),
        )
        .route(
            "/databases/ops/drop-db/review",
            post(records::review_database_removal),
        )
        .route("/databases/ops/drop-db", post(records::remove_database))
}

/// Snapshot files in the backup directory, newest first. Other files are not listed.
pub async fn list_backups(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    super::files::blocking(move || snapshot_list(&state)).await
}

fn snapshot_list(state: &AppState) -> anyhow::Result<serde_json::Value> {
    let mut items = Vec::new();
    let registered = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT name FROM backup_artifacts")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()?)
    })?;
    {
        let rd = fs::read_dir(&state.layout.backup_dir)?;
        for entry in rd.flatten() {
            if let Ok(meta) = entry.metadata() {
                if !meta.is_file() || !snapshots::valid_name(&entry.file_name().to_string_lossy()) {
                    continue;
                }
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                items.push(json!({
                    "name": entry.file_name().to_string_lossy(),
                    "registered": registered.contains(entry.file_name().to_string_lossy().as_ref()),
                    "size": meta.len(),
                    "revision": crate::ops::file_revision(&meta)?,
                    "modified": modified
                }));
            }
        }
    }
    items.sort_by_key(|v| std::cmp::Reverse(v["modified"].as_i64()));
    Ok(json!({
        "dir": state.layout.backup_dir.to_string_lossy(),
        "root": state.layout.root.to_string_lossy(),
        "items": items
    }))
}

pub async fn create_backup(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let state_for_job = state.clone();
    let name = crate::ops::run_audited(
        &state.db,
        "backup",
        crate::ops::Audit {
            scope: "backup",
            action: "create",
            target: "panel",
            actor: &user.username,
            ip: &ip,
        },
        || async move { snapshots::backup(state_for_job, 0, 0).await },
    )
    .await?;
    ok_value(json!({ "name": name }))
}

#[derive(serde::Deserialize)]
pub struct SelectedFile {
    revision: String,
}

/// Checks the recorded checksum, SQLite integrity and the core tables.
pub async fn verify_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(selected): Query<SelectedFile>,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let copy = state.clone();
    let file = name.clone();
    let sha256 = crate::ops::run_audited(
        &state.db,
        "backup",
        crate::ops::Audit {
            scope: "backup",
            action: "verify",
            target: &name,
            actor: &user.username,
            ip: &ip,
        },
        || async move {
            tokio::task::spawn_blocking(move || snapshots::verify(&copy, &file, &selected.revision))
                .await
                .map_err(anyhow::Error::from)?
        },
    )
    .await
    .map_err(super::files::file_error)?;

    ok_value(json!({ "sha256": sha256 }))
}

/// Streams a panel SQLite snapshot file for off-box archival.
pub async fn download_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(query): Query<crate::http::download::Version>,
    method: axum::http::Method,
    headers: HeaderMap,
) -> ApiResult {
    if !snapshots::valid_name(&name) {
        return Err(ApiError::bad_request("invalid backup filename"));
    }
    let download = crate::http::download::Download::new(
        &state.db,
        "backup",
        &name,
        user.username,
        method,
        headers,
    );
    let path = state.layout.backup_dir.join(&name);
    let file = crate::http::download::open(&path).await?;
    let digest = snapshots::registered_digest(&state, &name)?;
    download
        .send(
            file,
            &name,
            "application/vnd.sqlite3",
            query.revision.as_deref(),
            None,
            digest.as_deref(),
        )
        .await
}

/// Removes a panel backup snapshot file and its registered checksum record.
pub async fn delete_backup(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    Query(selected): Query<SelectedFile>,
    headers: HeaderMap,
) -> ApiResult {
    if !snapshots::valid_name(&name) {
        return Err(ApiError::bad_request("invalid backup filename"));
    }
    let ip = client_ip(&headers);
    let copy = state.clone();
    let file = name.clone();
    crate::ops::run_audited(
        &state.db,
        "backup",
        crate::ops::Audit {
            scope: "backup",
            action: "delete",
            target: &name,
            actor: &user.username,
            ip: &ip,
        },
        || async move {
            tokio::task::spawn_blocking(move || {
                snapshots::delete_snapshot(&copy, &file, &selected.revision)
            })
            .await
            .map_err(anyhow::Error::from)?
        },
    )
    .await
    .map_err(super::files::file_error)?;

    ok_value(json!({ "deleted": name }))
}
