//! Archives created by the installed recipe remain accessible when the service is down.
use crate::catalog::{AppPackage, archives};
use crate::http::error::{ApiError, ApiResult, ok_json};
use crate::http::extract::AdminUser;
use crate::state::AppState;
use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::Deserialize;

async fn package(state: &AppState, id: i64) -> Result<AppPackage, ApiError> {
    let catalog = state.catalog.clone();
    super::read_catalog(move || {
        let cfg = catalog
            .load_installed_config(id)?
            .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
        catalog
            .installed_package(&cfg.id, &cfg.deployment, id)
            .map_err(|e| ApiError::bad_request(e.to_string()))
    })
    .await
}

pub async fn list(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let pkg = package(&state, id).await?;
    let dir = state.layout.backup_dir.clone();
    let items = tokio::task::spawn_blocking(move || archives::list(&pkg, &dir, id))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct Download {
    name: String,
    revision: String,
}

pub async fn download(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    method: axum::http::Method,
    headers: HeaderMap,
    Query(query): Query<Download>,
) -> ApiResult {
    let pkg = package(&state, id).await?;
    let dir = state.layout.backup_dir.clone();
    let name = query.name;
    let download = crate::http::download::Download::new(
        &state.db,
        "backup",
        &format!("#{id} {name}"),
        user.username,
        method,
        headers,
    );
    let ((file, revision, digest), name) = tokio::task::spawn_blocking(move || {
        archives::open_download(&pkg, &dir, id, &name, &query.revision).map(|data| (data, name))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    download
        .send(
            tokio::fs::File::from_std(file),
            &name,
            "application/octet-stream",
            Some(&revision),
            None,
            Some(&digest),
        )
        .await
}
