use crate::{
    docker::registry::{self, Request},
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
        handlers::finish_change,
    },
    ops::{self, Audit},
    state::AppState,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State, rejection::JsonRejection},
    http::{HeaderMap, Method},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/containers/registries",
            get(list).post(save).put(save).delete(remove),
        )
        .route("/containers/registries/{id}/sync", post(sync))
}

async fn list(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let registries = registry::list(&state.db)?;
    let mut response = ok_value(json!({ "registries": registries }))?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

enum Change {
    Save(Request, bool),
    Remove(i64),
    Sync(i64),
}

async fn save(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    method: Method,
    body: Result<Json<Request>, JsonRejection>,
) -> ApiResult {
    // Deserialization diagnostics can include the submitted value.
    let Json(input) = body.map_err(|_| ApiError::bad_request("invalid registry request"))?;
    apply(
        state,
        admin,
        headers,
        Change::Save(input, method == Method::PUT),
    )
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    id: i64,
}

async fn remove(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    Query(input): Query<Identity>,
) -> ApiResult {
    apply(state, admin, headers, Change::Remove(input.id)).await
}

async fn sync(
    State(state): State<AppState>,
    admin: AdminUser,
    headers: HeaderMap,
    Path((_, id)): Path<(String, i64)>,
) -> ApiResult {
    apply(state, admin, headers, Change::Sync(id)).await
}

async fn apply(
    state: AppState,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    change: Change,
) -> ApiResult {
    let (action, target) = match &change {
        Change::Save(input, false) => ("registry.create", input.audit_target()),
        Change::Save(input, true) => ("registry.update", input.audit_target()),
        Change::Remove(id) => ("registry.delete", id.to_string()),
        Change::Sync(id) => ("registry.sync", id.to_string()),
    };
    let ip = client_ip(&headers);
    finish_change(async move {
        ops::run_audited(
            &state.db,
            "docker",
            Audit {
                scope: "docker",
                action,
                target: &target,
                actor: &user.username,
                ip: &ip,
            },
            || async {
                match change {
                    Change::Save(input, update) => {
                        input.save(&state.db, &state.layout, update).await
                    }
                    Change::Remove(id) => registry::delete(&state.db, id).await,
                    Change::Sync(id) => registry::synchronize(&state.db, &state.layout, id).await,
                }
            },
        )
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
        ok_value(json!({ "success": true }))
    })
    .await
}
