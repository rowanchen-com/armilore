//! Panel members (user accounts): list, create and delete.

use crate::auth::hash_password;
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

pub async fn list_members(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, username, role, enabled, mfa_enabled, created_at FROM users ORDER BY id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "username": r.get::<_, String>(1)?,
                "role": r.get::<_, String>(2)?,
                "enabled": r.get::<_, i64>(3)? != 0,
                "mfa_enabled": r.get::<_, i64>(4)? != 0,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateMemberRequest {
    username: String,
    password: String,
    #[serde(default = "default_role")]
    role: String,
}

fn default_role() -> String {
    "operator".into()
}

/// An unknown role becomes `viewer`.
pub async fn create_member(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateMemberRequest>,
) -> ApiResult {
    if req.username.trim().len() < 3 || req.password.len() < 8 {
        return Err(ApiError::bad_request(
            "username (>=3) and password (>=8) required",
        ));
    }
    let role = match req.role.as_str() {
        "admin" | "operator" | "viewer" => req.role.as_str(),
        _ => "viewer",
    };
    let hash = hash_password(&req.password)?;
    let now = Utc::now().timestamp();
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, ?4, ?4)",
            params![req.username.trim(), hash, role, now],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation(
        "member",
        "create",
        req.username.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id }))
}

/// Session administrators only, and never their own account. The member's MCP keys go too.
pub async fn delete_member(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    if user.id == 0 || user.id == id {
        return Err(ApiError::bad_request("cannot delete your own account"));
    }
    state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        tx.execute("DELETE FROM mcp_keys WHERE member_id=?1", [id])?;
        tx.execute("DELETE FROM users WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(())
    })?;
    state.db.log_operation(
        "member",
        "delete",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
