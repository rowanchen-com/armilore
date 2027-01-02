//! Private per-administrator extension choices. Built-ins come from the catalog.
use crate::{
    catalog::capabilities::valid_extension,
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::AdminUser,
    },
    state::AppState,
};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(super) fn routes() -> Router<AppState> {
    Router::new().route(
        "/runtimes/extension-presets",
        get(list).post(create).put(update).delete(remove),
    )
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Preset {
    id: Option<i64>,
    name: String,
    extensions: Vec<String>,
}

async fn list(State(state): State<AppState>, AdminUser(user): AdminUser) -> ApiResult {
    let rows = state.db.with_conn(|db| {
        let mut stmt = db.prepare(
            "SELECT id,name,extensions FROM extension_presets WHERE user_id=?1 ORDER BY name,id",
        )?;
        let mut cursor = stmt.query([user.id])?;
        let mut items = Vec::new();
        while let Some(row) = cursor.next()? {
            items.push(Preset {
                id: Some(row.get(0)?),
                name: row.get(1)?,
                extensions: serde_json::from_str(&row.get::<_, String>(2)?)?,
            });
        }
        Ok(items)
    })?;
    ok_json(rows)
}

async fn create(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Json(input): Json<Preset>,
) -> ApiResult {
    if input.id.is_some() {
        return Err(ApiError::bad_request("cannot supply an id on creation"));
    }
    save(&state, user.id, input)
}

async fn update(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Json(input): Json<Preset>,
) -> ApiResult {
    if input.id.is_none() {
        return Err(ApiError::bad_request("missing preset id"));
    }
    save(&state, user.id, input)
}

fn save(state: &AppState, user: i64, mut input: Preset) -> ApiResult {
    input.name = input.name.trim().to_owned();
    let mut seen = HashSet::new();
    if input.name.is_empty()
        || input.name.chars().count() > 64
        || input.name.chars().any(char::is_control)
        || input.extensions.join(",").len() > 4096
        || !input
            .extensions
            .iter()
            .all(|v| valid_extension(v) && seen.insert(v))
    {
        return Err(ApiError::bad_request(
            "invalid preset name or extension selection",
        ));
    }
    let payload = serde_json::to_string(&input.extensions)?;
    let id = state.db.with_conn(|db| {
        if let Some(id) = input.id {
            let n = db.execute(
                "UPDATE OR IGNORE extension_presets SET name=?1, extensions=?2 WHERE id=?3 AND user_id=?4",
                params![input.name,payload,id,user],
            )?;
            Ok((n == 1).then_some(id))
        } else {
            let n = db.execute(
                "INSERT INTO extension_presets(user_id,name,extensions)
                 SELECT ?1,?2,?3 WHERE (SELECT count(*) FROM extension_presets WHERE user_id=?1)<100
                 ON CONFLICT(user_id,name) DO NOTHING", params![user,input.name,payload],
            )?;
            Ok((n == 1).then(|| db.last_insert_rowid()))
        }
    })?.ok_or_else(|| ApiError::conflict("preset missing, duplicate name or preset limit reached"))?;
    input.id = Some(id);
    ok_json(input)
}

#[derive(Deserialize)]
struct Identity {
    id: i64,
}

async fn remove(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Query(query): Query<Identity>,
) -> ApiResult {
    let deleted = state.db.with_conn(|db| {
        Ok(db.execute(
            "DELETE FROM extension_presets WHERE id=?1 AND user_id=?2",
            params![query.id, user.id],
        )?)
    })?;
    if deleted == 0 {
        return Err(ApiError::not_found("preset not found"));
    }
    ok_value(serde_json::json!({"deleted":true}))
}
