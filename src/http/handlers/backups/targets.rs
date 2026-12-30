//! Admin-only destination editing and connectivity checks.
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::ops::{Audit, run_audited};
use crate::state::AppState;
use crate::storage::{self, StorageTarget, targets};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub async fn list_targets(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(targets::list(&state.db)?)
}

pub async fn save_target(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(target): Json<StorageTarget>,
) -> ApiResult {
    let id = run_audited(
        &state.db,
        "backup",
        Audit {
            scope: "backup",
            action: "save",
            target: &format!("storage:{}", target.name.trim()),
            actor: &user.username,
            ip: &client_ip(&headers),
        },
        || async { target.save(&state.db) },
    )
    .await
    .map_err(|err| ApiError::bad_request(err.to_string()))?;
    ok_value(json!({ "id": id }))
}

#[derive(Deserialize)]
pub struct Revision {
    revision: i64,
}

pub async fn delete_target(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    Query(expected): Query<Revision>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    run_audited(
        &state.db,
        "backup",
        Audit {
            scope: "backup",
            action: "delete",
            target: &format!("storage#{id}"),
            actor: &user.username,
            ip: &client_ip(&headers),
        },
        || async { targets::remove(&state.db, id, expected.revision) },
    )
    .await
    .map_err(|err| ApiError::conflict(err.to_string()))?;
    ok_value(json!({ "deleted": id }))
}

pub async fn test_target(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(expected): Json<Revision>,
) -> ApiResult {
    let target =
        targets::load(&state.db, id).map_err(|err| ApiError::not_found(err.to_string()))?;
    if target.revision != expected.revision {
        return Err(ApiError::conflict(
            "storage target changed, refresh the list",
        ));
    }
    let result = storage::test_target(state.layout.cert_dir(), &target).await;
    state.db.log_operation(
        "backup",
        "verify",
        &format!("storage:{}", target.name),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    state
        .db
        .with_conn(|c| targets::verify(c, id, expected.revision))
        .map_err(|err| ApiError::conflict(err.to_string()))?;
    match result {
        Ok(()) => ok_value(json!({ "reachable": true })),
        Err(err) => ok_value(json!({ "reachable": false, "error": err.to_string() })),
    }
}
