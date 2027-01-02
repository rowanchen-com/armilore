//! Controller-owned project grouping. Metadata changes never change Compose ownership.
use crate::{
    auth::sha256_hex,
    docker,
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminSession, client_ip},
    },
    state::AppState,
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/containers/compose-groups", get(list).put(save))
        .route("/containers/compose-import", post(import))
        .route("/containers/image-search", post(search))
}
#[derive(Deserialize)]
struct Keyword {
    query: String,
}
async fn search(_: AdminSession, Json(req): Json<Keyword>) -> ApiResult {
    Ok(ok_value(json!(
        docker::search_images(req.query.trim())
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?
    ))?)
}
#[derive(Deserialize)]
struct Directory {
    path: String,
}
async fn import(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Directory>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let path = req.path;
    let copy = state.clone();
    let result = tokio::task::spawn_blocking(move || docker::import_project(&copy, &path))
        .await
        .map_err(|_| ApiError::internal("import interrupted"))?;
    state.db.try_log_operation(
        "docker",
        "compose.import",
        "compose.yaml",
        &user.username,
        &ip,
        if result.is_ok() { "success" } else { "failed" },
    )?;
    let mut res = ok_value(result.map_err(|e| ApiError::bad_request(e.to_string()))?)?;
    res.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(res)
}

#[derive(Deserialize)]
struct Scope {
    node: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Groups {
    names: BTreeSet<String>,
    assignments: BTreeMap<String, String>,
}
#[derive(Deserialize)]
struct Change {
    revision: String,
    groups: Groups,
}
impl Scope {
    fn key(&self) -> String {
        format!("compose.groups.{}", self.node)
    }
    fn load(&self, state: &AppState) -> anyhow::Result<String> {
        Ok(state
            .db
            .get_setting(&self.key())?
            .unwrap_or_else(|| r#"{"names":[],"assignments":{}}"#.into()))
    }
}
async fn list(
    State(state): State<AppState>,
    _: AdminSession,
    Query(scope): Query<Scope>,
) -> ApiResult {
    let data = scope.load(&state)?;
    let groups: Groups =
        serde_json::from_str(&data).map_err(|_| ApiError::internal("invalid group metadata"))?;
    ok_value(json!({"groups":groups,"revision":sha256_hex(data)}))
}
async fn save(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    Query(scope): Query<Scope>,
    headers: HeaderMap,
    Json(change): Json<Change>,
) -> ApiResult {
    let g = change.groups;
    if g.names.len() > 100
        || g.assignments.len() > 4096
        || g.names.iter().any(|name| {
            name.trim() != name
                || name.is_empty()
                || name.chars().count() > 64
                || name.chars().any(char::is_control)
        })
        || g.assignments
            .iter()
            .any(|(project, name)| !docker::valid_name(project) || !g.names.contains(name))
    {
        return Err(ApiError::bad_request("invalid group or project name"));
    }
    let key = scope.key();
    let _guard =
        crate::ops::try_lock_resource(&key).ok_or_else(|| ApiError::conflict("groups busy"))?;
    if change.revision != sha256_hex(scope.load(&state)?) {
        return Err(ApiError::conflict("groups changed, refresh before saving"));
    }
    let data = json!(g).to_string();
    state.db.set_setting(&key, &data)?;
    state.db.log_operation(
        "docker",
        "compose.groups",
        &key,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"groups":g,"revision":sha256_hex(data)}))
}
