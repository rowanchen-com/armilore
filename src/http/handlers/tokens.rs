//! API tokens: list, create and delete. Only the SHA-256 of a token is stored; the token
//! itself is returned once, at creation.

use crate::auth::sha256_hex;
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub async fn list_api_tokens(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT t.id,t.name,t.scope,t.last_used_at,t.created_at,u.username
            FROM api_tokens t LEFT JOIN users u ON u.id=t.member_id ORDER BY t.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "scope": r.get::<_, String>(2)?,
                "last_used_at": r.get::<_, Option<i64>>(3)?,
                "created_at": r.get::<_, i64>(4)?,
                "owner": r.get::<_,Option<String>>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateTokenRequest {
    name: String,
    #[serde(default = "default_scope")]
    scope: String,
}

fn default_scope() -> String {
    "read".into()
}

/// Scope `read` or `admin`. Only a session can create tokens; a token cannot mint another.
pub async fn create_api_token(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateTokenRequest>,
) -> ApiResult {
    if req.name.trim().is_empty() {
        return Err(ApiError::bad_request("token name required"));
    }
    if !matches!(req.scope.as_str(), "read" | "admin") || user.id == 0 {
        return Err(ApiError::bad_request("invalid token scope or session"));
    }
    let raw_token = format!("arm_{}", random_alnum(36));
    let hash = sha256_hex(&raw_token);
    let now = Timestamp::now().as_second();
    let id = state.db.with_conn(|c| {
        let created = c.execute(
            "INSERT INTO api_tokens(name,scope,token_hash,created_at,member_id)
             SELECT ?1,?2,?3,?4,id FROM users WHERE id=?5 AND enabled=1 AND role='admin'",
            params![req.name.trim(), req.scope.trim(), hash, now, user.id],
        )?;
        anyhow::ensure!(created == 1, "administrator account is no longer active");
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation(
        "token",
        "create",
        req.name.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id, "token": raw_token }))
}

pub async fn delete_api_token(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state.db.with_conn(|c| {
        c.execute("DELETE FROM api_tokens WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation(
        "token",
        "delete",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
