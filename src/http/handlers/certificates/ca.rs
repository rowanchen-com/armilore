use super::import::only_pem;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminSession, client_ip};
use crate::state::AppState;
use crate::tls::ca::Request;
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, header},
    response::IntoResponse,
};
use rusqlite::OptionalExtension;
use serde_json::json;

pub(super) async fn list(State(state): State<AppState>, _: AdminSession) -> ApiResult {
    let list = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id,name,common_name,organization,org_unit,country,province,city,key_algorithm,fingerprint,not_before,not_after,created_at,
            (SELECT count(*) FROM certificates WHERE ca_id=a.id) AS issued FROM certificate_authorities a ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"common_name":r.get::<_,String>(2)?,
                "organization":r.get::<_,String>(3)?,"org_unit":r.get::<_,String>(4)?,"country":r.get::<_,String>(5)?,
                "province":r.get::<_,String>(6)?,"city":r.get::<_,String>(7)?,"key_algorithm":r.get::<_,String>(8)?,
                "fingerprint":r.get::<_,String>(9)?,"not_before":r.get::<_,i64>(10)?,"not_after":r.get::<_,i64>(11)?,
                "created_at":r.get::<_,i64>(12)?,"issued":r.get::<_,i64>(13)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_value(json!(list))
}

pub(super) async fn create(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Request>,
) -> ApiResult {
    let importing = !req.cert_pem.is_empty() || !req.key_pem.is_empty();
    if importing
        && !(only_pem(&req.cert_pem, &["CERTIFICATE"], false)
            && only_pem(
                &req.key_pem,
                &["PRIVATE KEY", "RSA PRIVATE KEY", "EC PRIVATE KEY"],
                false,
            ))
    {
        return Err(ApiError::bad_request("invalid root CA PEM"));
    }
    let ctx = state.clone();
    let lease = crate::ops::lock_resource("local-ca").await;
    let result = tokio::task::spawn_blocking(move || {
        let _lease = lease;
        req.insert(&ctx)
    })
    .await
    .map_err(|_| ApiError::internal("CA operation failed"))?;
    state.db.try_log_operation(
        "certificate_authority",
        if importing { "import" } else { "create" },
        &result.as_ref().map(i64::to_string).unwrap_or_default(),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    )?;
    let id = result.map_err(|_| ApiError::bad_request("invalid or duplicate root CA"))?;
    ok_value(json!({"id":id}))
}

pub(super) async fn delete(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    Path((_, id)): Path<(String, i64)>,
    headers: HeaderMap,
) -> ApiResult {
    let count = state.db.with_conn(|c| Ok(c.execute("DELETE FROM certificate_authorities WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM certificates WHERE ca_id=?1)", [id])?))?;
    state.db.try_log_operation(
        "certificate_authority",
        "delete",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        if count == 1 { "success" } else { "failed" },
    )?;
    if count != 1 {
        return Err(ApiError::conflict("CA is in use or no longer exists"));
    }
    ok_value(json!({"id":id}))
}

pub(super) async fn download(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    Path((_, id)): Path<(String, i64)>,
    headers: HeaderMap,
) -> ApiResult {
    let cert = state
        .db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT cert_pem FROM certificate_authorities WHERE id=?1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })?
        .ok_or_else(|| ApiError::not_found("CA not found"))?;
    if !only_pem(&cert, &["CERTIFICATE"], false) {
        return Err(ApiError::bad_request("invalid root CA PEM"));
    }
    state.db.try_log_operation(
        "certificate_authority",
        "download",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    )?;
    let name = format!("attachment; filename=\"ca-{id}.crt\"");
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-x509-ca-cert"),
            (header::CONTENT_DISPOSITION, name.as_str()),
            (header::CACHE_CONTROL, "no-store"),
        ],
        cert,
    )
        .into_response())
}
