//! API token issuance, source and expiry policies, suspension and revocation.
//! Scope and ownership are immutable. Secrets are returned once at issuance or rotation.

use crate::auth::{sha256_hex, tokens::normalize_sources};
use crate::config::random_alnum;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminSession, AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, put};

    axum::Router::new()
        .route("/tokens", get(list_api_tokens).post(create_api_token))
        .route("/tokens/{id}", put(update_policy).delete(delete_api_token))
}

pub async fn list_api_tokens(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT t.id,t.name,t.scope,t.last_used_at,t.created_at,u.username,
                    t.enabled,t.expires_at,t.allowed_ips,t.last_used_ip,t.revision,
                    t.expires_at<>0 AND t.expires_at<=unixepoch()
            FROM api_tokens t JOIN users u ON u.id=t.member_id ORDER BY t.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "scope": r.get::<_, String>(2)?,
                "last_used_at": r.get::<_, Option<i64>>(3)?,
                "created_at": r.get::<_, i64>(4)?,
                "owner": r.get::<_,String>(5)?,
                "enabled": r.get::<_,bool>(6)?,
                "expires_at": r.get::<_,i64>(7)?,
                "allowed_ips": r.get::<_,String>(8)?.lines().collect::<Vec<_>>(),
                "last_used_ip": r.get::<_,String>(9)?,
                "revision": r.get::<_,i64>(10)?,
                "expired": r.get::<_,bool>(11)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTokenRequest {
    name: String,
    #[serde(default = "default_scope")]
    scope: String,
    #[serde(default)]
    expires_at: i64,
    #[serde(default)]
    allowed_ips: Vec<String>,
}

fn default_scope() -> String {
    "read".into()
}

fn check_policy(name: &str, expires_at: i64, allowed_ips: &[String]) -> Result<String, ApiError> {
    if name.trim().is_empty() || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request("token name required"));
    }
    if expires_at != 0
        && (expires_at <= Timestamp::now().as_second()
            || Timestamp::from_second(expires_at).is_err())
    {
        return Err(ApiError::bad_request("invalid token expiration"));
    }
    normalize_sources(allowed_ips).map_err(|_| ApiError::bad_request("invalid token sources"))
}

/// Only administrator sessions can issue tokens. Metrics tokens are accepted only by /metrics.
pub async fn create_api_token(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<CreateTokenRequest>,
) -> ApiResult {
    let sources = check_policy(&req.name, req.expires_at, &req.allowed_ips)?;
    if !matches!(req.scope.as_str(), "read" | "metrics" | "admin") {
        return Err(ApiError::bad_request("invalid token scope"));
    }
    let raw_token = format!("arm_{}", random_alnum(36));
    let hash = sha256_hex(&raw_token);
    let now = Timestamp::now().as_second();
    let id = state.db.with_conn(|c| {
        let created = c.execute(
            "INSERT INTO api_tokens(name,scope,token_hash,created_at,member_id,expires_at,allowed_ips)
             SELECT ?1,?2,?3,?4,id,?6,?7 FROM users WHERE id=?5 AND enabled=1 AND role='admin'",
            params![req.name.trim(), req.scope, hash, now, user.id, req.expires_at, sources],
        )?;
        anyhow::ensure!(created == 1, "administrator account is no longer active");
        Ok(c.last_insert_rowid())
    })?;
    state.db.log_operation(
        "token",
        "create",
        &format!("{} · {} · #{id}", req.name.trim(), req.scope),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id, "token": raw_token }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyRequest {
    #[serde(default)]
    rotate: bool,
    revision: i64,
    name: String,
    enabled: bool,
    expires_at: i64,
    allowed_ips: Vec<String>,
}

async fn update_policy(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<PolicyRequest>,
) -> ApiResult {
    let name = req.name.trim();
    let sources = check_policy(&req.name, req.expires_at, &req.allowed_ips)?;
    let token = req.rotate.then(|| format!("arm_{}", random_alnum(36)));
    let hash = token.as_ref().map(sha256_hex);
    let changed = state.db.with_conn(|c| {
        Ok(c.execute(
            "UPDATE api_tokens SET name=?1, enabled=?2, expires_at=?3, allowed_ips=?4, revision=revision+1,
             token_hash=coalesce(?8,token_hash), last_used_at=CASE WHEN ?8 IS NULL THEN last_used_at ELSE NULL END,
             last_used_ip=CASE WHEN ?8 IS NULL THEN last_used_ip ELSE '' END
             WHERE id=?5 AND revision=?6
               AND EXISTS (SELECT 1 FROM users WHERE id=?7 AND enabled=1 AND role='admin')",
            params![name, req.enabled, req.expires_at, sources, id, req.revision, user.id,hash],
        )?)
    })?;
    if changed == 0 {
        return Err(ApiError::conflict("token policy changed"));
    }
    state.db.log_operation(
        "token",
        if req.rotate { "rotate" } else { "update" },
        &format!(
            "{name} · #{id} · enabled={} · expires={} · sources={}",
            req.enabled,
            req.expires_at,
            sources.lines().count()
        ),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    let mut result = json!({"id": id, "revision": req.revision + 1});
    if let Some(value) = token {
        result["token"] = json!(value);
    }
    ok_value(result)
}

pub async fn delete_api_token(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
) -> ApiResult {
    let deleted = state
        .db
        .with_conn(|c| Ok(c.execute("DELETE FROM api_tokens WHERE id = ?1", params![id])?))?;
    if deleted == 0 {
        return Err(ApiError::not_found("token not found"));
    }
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
