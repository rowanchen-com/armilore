//! Stored site certificates: list, create (self-signed or uploaded PEM) and delete.

use crate::auth::sha256_hex;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use crate::tls::generate_self_signed_20y;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub async fn list_certificates(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, source, domains_json, issuer, fingerprint, not_before, not_after, bound_panel, created_at
             FROM certificates ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let domains_raw: String = r.get(3)?;
            let domains: Vec<String> = serde_json::from_str(&domains_raw).unwrap_or_default();
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "source": r.get::<_, String>(2)?,
                "domains": domains,
                "issuer": r.get::<_, String>(4)?,
                "fingerprint": r.get::<_, String>(5)?,
                "not_before": r.get::<_, i64>(6)?,
                "not_after": r.get::<_, i64>(7)?,
                "bound_panel": r.get::<_, i64>(8)? != 0,
                "created_at": r.get::<_, i64>(9)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateCertificateRequest {
    name: String,
    /// `self_signed` or `manual`.
    #[serde(default = "default_cert_source")]
    source: String,
    #[serde(default)]
    domains: Vec<String>,
    #[serde(default)]
    cert_pem: String,
    #[serde(default)]
    key_pem: String,
}

fn default_cert_source() -> String {
    "self_signed".into()
}

/// A manual upload is only checked for PEM markers; its expiry is recorded as one year
/// from now.
pub async fn create_certificate(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateCertificateRequest>,
) -> ApiResult {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::bad_request("certificate name required"));
    }
    let now = Utc::now().timestamp();

    let (source, domains, issuer, fingerprint, not_after, cert_pem, key_pem) = match req
        .source
        .as_str()
    {
        "self_signed" => {
            let cert = generate_self_signed_20y(&req.domains)?;
            (
                "self_signed".to_string(),
                cert.sans,
                "Armilore Self-Signed (20y)".to_string(),
                cert.fingerprint,
                cert.not_after,
                cert.cert_pem,
                cert.key_pem,
            )
        }
        "manual" => {
            if !req.cert_pem.contains("BEGIN CERTIFICATE") || !req.key_pem.contains("PRIVATE KEY") {
                return Err(ApiError::bad_request(
                    "valid PEM certificate and private key required",
                ));
            }
            let fp = sha256_hex(&req.cert_pem);
            (
                "manual".to_string(),
                req.domains,
                "Manual PEM Upload".to_string(),
                fp,
                now + 365 * 86400,
                req.cert_pem.trim().to_string(),
                req.key_pem.trim().to_string(),
            )
        }
        _ => {
            return Err(ApiError::bad_request(
                "supported sources: self_signed, manual",
            ));
        }
    };

    let domains_json = serde_json::to_string(&domains).unwrap_or_else(|_| "[]".into());
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO certificates (name, source, domains_json, issuer, fingerprint, not_before, not_after, cert_pem, key_pem, bound_panel, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?6)",
            params![name, source, domains_json, issuer, fingerprint, now, not_after, cert_pem, key_pem],
        )?;
        Ok(c.last_insert_rowid())
    })?;

    state.db.log_operation(
        "certificate",
        "create",
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id }))
}

/// Refuses a certificate bound to the panel.
pub async fn delete_certificate(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let bound: i64 = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT bound_panel FROM certificates WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap_or(0))
    })?;
    if bound != 0 {
        return Err(ApiError::bad_request(
            "cannot delete certificate currently bound to panel",
        ));
    }
    state.db.with_conn(|c| {
        c.execute("DELETE FROM certificates WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation(
        "certificate",
        "delete",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
