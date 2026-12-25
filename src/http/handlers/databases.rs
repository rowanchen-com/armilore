//! Database connection profiles: list, save (upsert by name) and delete. Listing never
//! returns the stored password.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub async fn list_db_profiles(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT name, engine, host, port, username, created_at FROM database_profiles ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "name": r.get::<_, String>(0)?,
                "engine": r.get::<_, String>(1)?,
                "host": r.get::<_, String>(2)?,
                "port": r.get::<_, i64>(3)?,
                "username": r.get::<_, String>(4)?,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveDbProfileRequest {
    name: String,
    engine: String,
    host: String,
    port: i64,
    username: String,
    #[serde(default)]
    password: String,
}

pub async fn save_db_profile(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveDbProfileRequest>,
) -> ApiResult {
    if req.name.trim().is_empty() || req.host.trim().is_empty() {
        return Err(ApiError::bad_request("name and host required"));
    }
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO database_profiles (name, engine, host, port, username, password, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(name) DO UPDATE SET engine=excluded.engine, host=excluded.host, port=excluded.port, username=excluded.username, password=excluded.password",
            params![
                req.name.trim(),
                req.engine.trim(),
                req.host.trim(),
                req.port,
                req.username.trim(),
                req.password,
                now
            ],
        )?;
        Ok(())
    })?;
    state.db.log_operation(
        "database",
        "save_profile",
        req.name.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "saved": true }))
}

pub async fn delete_db_profile(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute(
            "DELETE FROM database_profiles WHERE name = ?1",
            params![name],
        )?;
        Ok(())
    })?;
    state.db.log_operation(
        "database",
        "delete_profile",
        &name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": name }))
}
