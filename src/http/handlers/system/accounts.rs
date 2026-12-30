//! Host users and groups. Panel login accounts are managed separately.
use crate::host::accounts::{self, Change, NewUser};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct UserId {
    uid: u32,
}

#[derive(Deserialize)]
pub struct GroupId {
    gid: u32,
}

#[derive(Deserialize)]
pub struct NewGroup {
    name: String,
}

pub async fn list(_: AdminUser) -> ApiResult {
    let data = tokio::task::spawn_blocking(accounts::inventory)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    ok_json(data)
}

async fn mutate(
    state: AppState,
    actor: String,
    headers: HeaderMap,
    name: String,
    change: Change,
) -> ApiResult {
    let ip = client_ip(&headers);
    super::super::finish_change(async move {
        crate::ops::run_audited(
            &state.db,
            "system-accounts",
            crate::ops::Audit {
                scope: "system",
                action: change.action(),
                target: &name,
                actor: &actor,
                ip: &ip,
            },
            || change.apply(&name),
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"name":name,"action":change.action()}))
    })
    .await
}

pub async fn create_user(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<NewUser>,
) -> ApiResult {
    mutate(
        state,
        user.username,
        headers,
        req.name.clone(),
        Change::CreateUser(req),
    )
    .await
}

pub async fn control_user(
    State(state): State<AppState>,
    Path((_entrance, name, action)): Path<(String, String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UserId>,
) -> ApiResult {
    let change = match action.as_str() {
        "lock" => Change::Lock(req.uid),
        "unlock" => Change::Unlock(req.uid),
        "delete" => Change::DeleteUser(req.uid),
        _ => return Err(ApiError::bad_request("unsupported user action")),
    };
    mutate(state, user.username, headers, name, change).await
}

pub async fn create_group(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<NewGroup>,
) -> ApiResult {
    mutate(state, user.username, headers, req.name, Change::CreateGroup).await
}

pub async fn delete_group(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    Query(req): Query<GroupId>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    mutate(
        state,
        user.username,
        headers,
        name,
        Change::DeleteGroup(req.gid),
    )
    .await
}
