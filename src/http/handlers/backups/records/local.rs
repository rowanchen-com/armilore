//! Local copies are addressed by ledger ID. Never accept a backup path or a
//! trusted digest from the browser.
use super::super::SelectedFile;
use crate::{
    backups, files,
    http::{
        download::{Download, Version},
        error::{ApiError, ApiResult},
        extract::{AdminUser, client_ip},
        handlers::scan::scan,
    },
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, Method},
};
use rusqlite::OptionalExtension;
use serde_json::json;

struct CopyInfo {
    scope: String,
    filename: String,
    size: u64,
    sha256: String,
}

impl CopyInfo {
    fn load(state: &AppState, id: i64) -> Result<Self, ApiError> {
        state
            .db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT scope, filename, size, sha256 FROM backup_records WHERE id = ?1",
                    [id],
                    |r| {
                        Ok(Self {
                            scope: r.get(0)?,
                            filename: r.get(1)?,
                            size: r.get(2)?,
                            sha256: r.get(3)?,
                        })
                    },
                )
                .optional()?)
            })?
            .ok_or_else(|| ApiError::not_found("backup record not found"))
    }
}

pub async fn download_record(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    Query(query): Query<Version>,
    method: Method,
    headers: HeaderMap,
) -> ApiResult {
    let info = CopyInfo::load(&state, id)?;
    let download = Download::new(
        &state.db,
        "backup",
        &info.filename,
        user.username,
        method,
        headers,
    );
    let path = backups::record_path(&state, &info.scope, &info.filename)
        .map_err(|e| ApiError::not_found(e.to_string()))?;
    let file = crate::http::download::open(&path).await?;
    download
        .send(
            file,
            &info.filename,
            "application/octet-stream",
            query.revision.as_deref(),
            Some(info.size),
            Some(&info.sha256),
        )
        .await
}

pub async fn verify_local(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<SelectedFile>,
) -> ApiResult {
    let info = CopyInfo::load(&state, id)?;
    let ip = client_ip(&headers);
    scan(state, move |state, events| {
        let result = backups::record_path(state, &info.scope, &info.filename).and_then(|path| {
            files::checked_sha256(&path, &request.revision, info.size, |bytes| {
                events.update(|| json!({ "bytes": bytes }))?;
                Ok(())
            })
        });
        let matched = result
            .as_ref()
            .is_ok_and(|actual| actual.eq_ignore_ascii_case(&info.sha256));
        let status = if matched {
            "success"
        } else if events.closed() {
            "interrupted"
        } else {
            "failed"
        };
        state.db.log_operation(
            "backup",
            "verify_local",
            &info.filename,
            &user.username,
            &ip,
            status,
        );
        let actual = result?;
        Ok(
            json!({"sha256":actual, "expected":info.sha256, "matched":matched, "revision":request.revision}),
        )
    })
}
