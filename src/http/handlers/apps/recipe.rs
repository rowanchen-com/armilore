//! Update the selected instance's management scripts only on explicit admin approval.
use crate::catalog::{RecipePlan, RecipeSelection, checkout_lock};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde_json::json;

pub async fn plan(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let plan: RecipePlan = super::read_catalog(move || {
        state
            .catalog
            .recipe_plan(id)
            .map_err(|e| ApiError::bad_request(e.to_string()))
    })
    .await?;
    ok_json(plan)
}

pub async fn select(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(selection): Json<RecipeSelection>,
) -> ApiResult {
    // A corrupted active recipe must not prevent reverting to the original.
    // Only the identity is needed to take the lock, not the editable settings.
    let identity = state
        .catalog
        .recipe_identity(id)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if identity.version != selection.version
        || [&selection.target, &selection.current, &selection.original]
            .iter()
            .any(|v| v.len() != 64 || !v.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(ApiError::bad_request("invalid management recipe selection"));
    }
    let guard = crate::ops::try_lock_resource(&format!("app:{}", identity.package))
        .ok_or_else(|| ApiError::conflict("application busy; retry after current tasks finish"))?;
    let write = checkout_lock()
        .try_write()
        .map_err(|_| ApiError::conflict("catalog busy; retry after current tasks finish"))?;
    let ip = client_ip(&headers);
    tokio::task::spawn_blocking(move || {
        let _locks = (guard, write);
        let result = state.catalog.select_recipe(id, &selection);
        state.db.log_operation(
            "app",
            if selection.repair {
                "recipe_repair"
            } else if selection.target == selection.original {
                "recipe_restore"
            } else {
                "recipe"
            },
            &format!(
                "{} #{} {} -> {}",
                identity.name, id, selection.current, selection.target
            ),
            &user.username,
            &ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        result
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"saved":true}))
}
