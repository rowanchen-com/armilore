//! Stored site certificates: inventory, PEM import, export and deletion.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminSession, AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use crate::tls::site_certificate;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route(
            "/certificates",
            get(list_certificates).post(create_certificate),
        )
        .route("/certificates/{id}/coverage", post(coverage))
        .route("/certificates/{id}/download", post(download_certificate))
        .route("/certificates/{id}", delete(delete_certificate))
}

pub async fn list_certificates(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    let now = Timestamp::now().as_second();
    let items = state.db.with_conn(|c| {
        // Include disabled sites. Their configurations still reference the certificate.
        let mut stmt = c.prepare(
            "WITH bindings AS (
                SELECT json_extract(spec_json,'$.certificate_id') AS cert_id,
                       json_group_array(json_object('name',name,'domain',primary_domain,'enabled',enabled)) AS sites
                FROM websites GROUP BY cert_id
             ), issued AS (
                SELECT certificate_id, max(id) AS order_id FROM acme_orders
                WHERE certificate_id > 0 GROUP BY certificate_id
             )
             SELECT c.id,c.name,c.source,c.domains_json,c.issuer,c.fingerprint,c.not_before,c.not_after,
                    c.bound_panel,c.created_at,coalesce(b.sites,'[]'),
                    i.order_id IS NOT NULL, a.id, a.name, a.provider,
                    CASE WHEN c.issuer='Manual PEM Upload' OR c.issuer LIKE 'ACME (%)'
                         THEN c.cert_pem END
             FROM certificates c LEFT JOIN bindings b ON b.cert_id=c.id
             LEFT JOIN issued i ON i.certificate_id=c.id
             LEFT JOIN acme_orders o ON ?1 AND o.id=i.order_id
             LEFT JOIN acme_accounts a ON a.id=o.account_id
             ORDER BY c.id DESC",
        )?;
        let mut rows = stmt.query([user.is_admin()])?;
        let mut items = Vec::new();
        while let Some(r) = rows.next()? {
            let domains_raw: String = r.get(3)?;
            let mut issuer: String = r.get(4)?;
            let staging = issuer.contains("letsencrypt_staging");
            // Older uploads stored user-entered labels instead of SANs. Never
            // offer those labels as proof of coverage, even if parsing fails.
            let domains: Vec<String> = if let Some(pem) = r.get::<_, Option<String>>(15)? {
                if let Ok(leaf) = site_certificate(&pem) {
                    issuer = leaf.issuer;
                    leaf.domains
                } else {
                    Vec::new()
                }
            } else {
                serde_json::from_str(&domains_raw).unwrap_or_default()
            };
            let sites: serde_json::Value = serde_json::from_str(&r.get::<_, String>(10)?)?;
            let account = if let Some(id) = r.get::<_,Option<i64>>(12)? {
                Some(json!({"id":id, "name":r.get::<_,String>(13)?, "provider":r.get::<_,String>(14)?}))
            } else { None };
            items.push(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "source": r.get::<_, String>(2)?,
                "domains": domains,
                "issuer": issuer,
                "staging": staging,
                "fingerprint": r.get::<_, String>(5)?,
                "not_before": r.get::<_, i64>(6)?,
                "not_after": r.get::<_, i64>(7)?,
                "bound_panel": r.get::<_, i64>(8)? != 0,
                "created_at": r.get::<_, i64>(9)?,
                "sites": sites,
                "bound_acme": r.get::<_, bool>(11)?,
                "acme_account":account,
                "server_time": now,
            }));
        }
        Ok(items)
    })?;
    ok_json(items)
}

/// Return only the unmatched names and the fingerprint of the actual leaf.
/// Publication revalidates the pair under the site lock.
pub async fn coverage(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
    Json(mut names): Json<Vec<String>>,
) -> ApiResult {
    if !(1..=6500).contains(&names.len()) {
        return Err(ApiError::bad_request(
            "provide names for up to 100 sites with 64 aliases each",
        ));
    }
    for name in &mut names {
        *name = crate::sites::nginx::normalize_site_domain(name)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    let (cert, key, start, end): (String, String, i64, i64) = state
        .db
        .with_conn(|c| {
            use rusqlite::OptionalExtension;
            Ok(c.query_row(
                "SELECT cert_pem,key_pem,not_before,not_after FROM certificates WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?)
        })?
        .ok_or_else(|| ApiError::not_found("certificate not found"))?;
    if !(start..end).contains(&Timestamp::now().as_second()) {
        return Err(ApiError::bad_request("certificate is not currently valid"));
    }
    let (fingerprint, missing) =
        tokio::task::spawn_blocking(move || crate::tls::site_pair_coverage(&cert, &key, &names))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({"fingerprint":fingerprint,"missing":missing}))
}

#[derive(Deserialize)]
pub struct CreateCertificateRequest {
    #[serde(default)]
    name: String,
    #[serde(default)]
    cert_pem: String,
    #[serde(default)]
    key_pem: String,
}

/// Manual imports use the supplied certificate's actual validity period.
pub async fn create_certificate(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateCertificateRequest>,
) -> ApiResult {
    let cert_pem = req.cert_pem.trim();
    let key_pem = req.key_pem.trim();
    if cert_pem.contains("PRIVATE KEY") {
        return Err(ApiError::bad_request(
            "private key supplied in certificate chain",
        ));
    }
    let invalid = || ApiError::bad_request("valid PEM certificate and private key required");
    let fingerprint = crate::tls::check_site_pair(cert_pem, key_pem, &[]).map_err(|_| invalid())?;
    let leaf = site_certificate(cert_pem).map_err(|_| invalid())?;
    if leaf.domains.is_empty() {
        return Err(ApiError::bad_request("certificate has no DNS or IP name"));
    }
    let name = match req.name.trim() {
        "" => leaf.name.as_str(),
        label => label,
    };
    let now = Timestamp::now().as_second();
    let domains_json = serde_json::to_string(&leaf.domains)?;
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO certificates (name, source, domains_json, issuer, fingerprint, not_before, not_after, cert_pem, key_pem, bound_panel, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10)",
            params![name, "manual", domains_json, leaf.issuer, fingerprint, leaf.not_before, leaf.not_after, cert_pem, key_pem, now],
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

/// Private keys are only returned on an explicit, audited administrator export.
async fn download_certificate(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
) -> ApiResult {
    use rusqlite::OptionalExtension;
    let (cert, key): (String, String) = state
        .db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT cert_pem,key_pem FROM certificates WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
        })?
        .ok_or_else(|| ApiError::not_found("certificate not found"))?;
    state.db.log_operation(
        "certificate",
        "download",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    let mut response = ok_json(format!("{}\n{}\n", cert.trim(), key.trim()))?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
pub struct DeleteCertificate {
    order_id: Option<i64>,
    last_task_id: Option<i64>,
}

/// Only remove a renewal order when the administrator confirmed that specific
/// idle attempt. Roll both deletions back if any binding appeared meanwhile.
pub async fn delete_certificate(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(request): Query<DeleteCertificate>,
) -> ApiResult {
    let _guard = crate::sites::apply::lock().await;
    let deleted = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        if let Some(order) = request.order_id {
            let removed = tx.execute(
                "DELETE FROM acme_orders WHERE id=?1 AND certificate_id=?2 AND last_task_id=?3
                 AND status NOT IN ('issuing', 'deploying') AND json_array_length(pending_sites)=0",
                params![order, id, request.last_task_id],
            )?;
            if removed == 0 {
                return Ok(0);
            }
        }
        let deleted = tx.execute(
            "DELETE FROM certificates WHERE id=?1 AND bound_panel=0
             AND NOT EXISTS(SELECT 1 FROM websites WHERE json_extract(spec_json,'$.certificate_id')=?1)
             AND NOT EXISTS(SELECT 1 FROM acme_orders WHERE certificate_id=?1)",
            [id],
        )?;
        if deleted != 0 {
            tx.commit()?;
        }
        Ok(deleted)
    })?;
    if deleted == 0 {
        return Err(ApiError::bad_request(
            "certificate is in use or does not exist",
        ));
    }
    if let Some(order) = request.order_id {
        state.db.log_operation(
            "certificate",
            "delete",
            &format!("acme-order#{order}"),
            &user.username,
            &client_ip(&headers),
            "success",
        );
    }
    for extension in ["pem", "key"] {
        for file in [
            state
                .layout
                .site_cert_dir()
                .join(format!("site-{id}.{extension}")),
            state
                .layout
                .root
                .join(format!("panel/cert/site-{id}.{extension}")),
        ] {
            if let Err(err) = std::fs::remove_file(file)
                && err.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!("certificate file cleanup: {err}");
            }
        }
    }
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
