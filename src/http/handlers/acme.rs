//! ACME HTTP administration: accounts, DNS-01 providers, and certificate issuance/renewal orders.

use crate::acme::{AcmeKey, directory_for_provider, execute_order};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::nginx::normalize_domain;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

pub async fn list_accounts(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, email, provider, directory_url, account_url, created_at
             FROM acme_accounts ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "email": r.get::<_, String>(2)?,
                "provider": r.get::<_, String>(3)?,
                "directory_url": r.get::<_, String>(4)?,
                "registered": !r.get::<_, String>(5)?.is_empty(),
                "created_at": r.get::<_, i64>(6)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateAcmeAccountRequest {
    name: String,
    email: String,
    #[serde(default = "default_ca")]
    provider: String,
    #[serde(default)]
    eab_kid: String,
    #[serde(default)]
    eab_hmac: String,
}

fn default_ca() -> String {
    "letsencrypt".into()
}

pub async fn create_account(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateAcmeAccountRequest>,
) -> ApiResult {
    let name = req.name.trim();
    let email = req.email.trim();
    if name.is_empty() || name.len() > 80 || !email.contains('@') || email.len() > 160 {
        return Err(ApiError::bad_request(
            "valid account name and email required",
        ));
    }
    let directory =
        directory_for_provider(&req.provider).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let key = AcmeKey::generate().map_err(|e| ApiError::internal(e.to_string()))?;
    let now = Timestamp::now().as_second();
    let ip = client_ip(&headers);

    let id = crate::ops::run_audited(
        &state.db,
        "acme",
        "certificate",
        "create",
        name,
        &user.username,
        &ip,
        || async {
            state.db.with_conn(|c| {
                c.execute(
                    "INSERT INTO acme_accounts (name, email, provider, directory_url, key_pem, eab_kid, eab_hmac, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        name,
                        email,
                        req.provider.trim().to_ascii_lowercase(),
                        directory,
                        key.pem,
                        req.eab_kid.trim(),
                        req.eab_hmac.trim(),
                        now
                    ],
                )?;
                Ok(c.last_insert_rowid())
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "id": id }))
}

pub async fn delete_account(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let deleted = state.db.with_conn(|c| {
        Ok(c.execute(
            "DELETE FROM acme_accounts WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM acme_orders WHERE account_id=?1)",
            [id],
        )?)
    })?;
    if deleted == 0 {
        return Err(ApiError::bad_request(
            "ACME account is in use by orders or not found",
        ));
    }
    state.db.log_operation(
        "certificate",
        "delete",
        &format!("acme-account#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}

pub async fn list_dns_providers(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, provider, created_at FROM acme_dns_providers ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "provider": r.get::<_, String>(2)?,
                "created_at": r.get::<_, i64>(3)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateDnsProviderRequest {
    name: String,
    provider: String,
    credentials: Value,
}

pub async fn create_dns_provider(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateDnsProviderRequest>,
) -> ApiResult {
    let name = req.name.trim();
    let provider = req.provider.trim().to_ascii_lowercase();
    if name.is_empty()
        || name.len() > 80
        || !matches!(provider.as_str(), "cloudflare" | "aliyun" | "dnspod")
        || !req.credentials.is_object()
    {
        return Err(ApiError::bad_request(
            "valid name, provider (cloudflare/aliyun/dnspod) and credentials object required",
        ));
    }
    let creds_json = serde_json::to_string(&req.credentials)?;
    let now = Timestamp::now().as_second();
    let id = state
        .db
        .with_conn(|c| {
            c.execute(
                "INSERT INTO acme_dns_providers (name, provider, credentials_json, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![name, provider, creds_json, now],
            )?;
            Ok(c.last_insert_rowid())
        })
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "certificate",
        "create",
        &format!("dns-provider:{name}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "id": id }))
}

pub async fn delete_dns_provider(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let deleted = state.db.with_conn(|c| {
        Ok(c.execute(
            "DELETE FROM acme_dns_providers WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM acme_orders WHERE dns_provider_id=?1)",
            [id],
        )?)
    })?;
    if deleted == 0 {
        return Err(ApiError::bad_request(
            "DNS provider is in use by ACME orders or not found",
        ));
    }
    state.db.log_operation(
        "certificate",
        "delete",
        &format!("dns-provider#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}

pub async fn list_orders(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT o.id, o.certificate_id, o.account_id, a.name, o.dns_provider_id,
                    COALESCE(d.name, ''), o.domains_json, o.challenge_type, o.auto_renew,
                    o.renew_before_days, o.status, o.last_error, o.last_attempt_at,
                    COALESCE(cert.not_after, 0), o.created_at
             FROM acme_orders o
             JOIN acme_accounts a ON a.id = o.account_id
             LEFT JOIN acme_dns_providers d ON d.id = o.dns_provider_id
             LEFT JOIN certificates cert ON cert.id = o.certificate_id
             ORDER BY o.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let dom_raw: String = r.get(6)?;
            let domains: Vec<String> = serde_json::from_str(&dom_raw).unwrap_or_default();
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "certificate_id": r.get::<_, i64>(1)?,
                "account_id": r.get::<_, i64>(2)?,
                "account_name": r.get::<_, String>(3)?,
                "dns_provider_id": r.get::<_, i64>(4)?,
                "dns_provider_name": r.get::<_, String>(5)?,
                "domains": domains,
                "challenge_type": r.get::<_, String>(7)?,
                "auto_renew": r.get::<_, i64>(8)? != 0,
                "renew_before_days": r.get::<_, i64>(9)?,
                "status": r.get::<_, String>(10)?,
                "last_error": r.get::<_, String>(11)?,
                "last_attempt_at": r.get::<_, i64>(12)?,
                "not_after": r.get::<_, i64>(13)?,
                "created_at": r.get::<_, i64>(14)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateAcmeOrderRequest {
    account_id: i64,
    #[serde(default)]
    dns_provider_id: i64,
    domains: Vec<String>,
    #[serde(default = "default_challenge")]
    challenge_type: String,
    #[serde(default = "default_true")]
    auto_renew: bool,
    #[serde(default = "default_renew_days")]
    renew_before_days: i64,
    #[serde(default)]
    issue_now: bool,
}

fn default_challenge() -> String {
    "http01".into()
}
fn default_true() -> bool {
    true
}
fn default_renew_days() -> i64 {
    30
}

pub async fn create_order(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateAcmeOrderRequest>,
) -> ApiResult {
    let challenge = req.challenge_type.trim().to_ascii_lowercase();
    if !matches!(challenge.as_str(), "http01" | "dns01") {
        return Err(ApiError::bad_request(
            "challenge_type must be http01 or dns01",
        ));
    }
    if req.domains.is_empty() || req.domains.len() > 32 {
        return Err(ApiError::bad_request("1 to 32 domains required"));
    }
    let mut normalized = Vec::new();
    for raw in &req.domains {
        let trimmed = raw.trim().to_ascii_lowercase();
        let domain = if let Some(rest) = trimmed.strip_prefix("*.") {
            if challenge != "dns01" {
                return Err(ApiError::bad_request(
                    "wildcard certificates require dns01 challenge",
                ));
            }
            format!(
                "*.{}",
                normalize_domain(rest).map_err(|e| ApiError::bad_request(e.to_string()))?
            )
        } else {
            normalize_domain(&trimmed).map_err(|e| ApiError::bad_request(e.to_string()))?
        };
        if !normalized.contains(&domain) {
            normalized.push(domain);
        }
    }
    if challenge == "dns01" && req.dns_provider_id <= 0 {
        return Err(ApiError::bad_request(
            "dns_provider_id is required for dns01",
        ));
    }
    let now = Timestamp::now().as_second();
    let domains_json = serde_json::to_string(&normalized)?;
    let order_id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO acme_orders (account_id, dns_provider_id, domains_json, challenge_type, auto_renew, renew_before_days, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?7)",
            params![
                req.account_id,
                req.dns_provider_id,
                domains_json,
                challenge,
                i64::from(req.auto_renew),
                req.renew_before_days.clamp(7, 60),
                now
            ],
        )?;
        Ok(c.last_insert_rowid())
    })?;

    state.db.log_operation(
        "certificate",
        "create",
        &format!("acme-order:{order_id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );

    if req.issue_now {
        let st = state.clone();
        tokio::spawn(async move {
            let _lock = crate::ops::lock_resource("acme").await;
            if let Err(err) = execute_order(&st, order_id).await {
                let _ = st.db.with_conn(|c| {
                    c.execute(
                        "UPDATE acme_orders SET status='error', last_error=?2, last_attempt_at=?3, updated_at=?3 WHERE id=?1",
                        params![order_id, err.to_string(), Timestamp::now().as_second()],
                    )?;
                    Ok(())
                });
            }
        });
    }

    ok_value(json!({ "id": order_id, "status": if req.issue_now { "issuing" } else { "pending" } }))
}

pub async fn renew_order(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let ip = client_ip(&headers);
    let cert_id = crate::ops::run_audited(
        &state.db,
        "acme",
        "certificate",
        "apply",
        &format!("acme-order#{id}"),
        &user.username,
        &ip,
        || async {
            match execute_order(&state, id).await {
                Ok(cid) => Ok(cid),
                Err(err) => {
                    let _ = state.db.with_conn(|c| {
                        c.execute(
                            "UPDATE acme_orders SET status='error', last_error=?2, last_attempt_at=?3, updated_at=?3 WHERE id=?1",
                            params![id, err.to_string(), Timestamp::now().as_second()],
                        )?;
                        Ok(())
                    });
                    Err(err)
                }
            }
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "order_id": id, "certificate_id": cert_id, "status": "valid" }))
}

pub async fn delete_order(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    state
        .db
        .with_conn(|c| Ok(c.execute("DELETE FROM acme_orders WHERE id = ?1", [id])?))?;
    state.db.log_operation(
        "certificate",
        "delete",
        &format!("acme-order#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}
