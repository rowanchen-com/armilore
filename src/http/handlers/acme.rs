//! ACME HTTP administration: accounts, DNS-01 providers, and certificate issuance/renewal orders.

use crate::acme::{AcmeKey, deployment, directory_for_provider, orders};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::nginx::normalize_domain;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route("/acme/accounts", get(list_accounts).post(create_account))
        .route("/acme/accounts/{id}", delete(delete_account))
        .route(
            "/acme/dns-providers",
            get(list_dns_providers).post(create_dns_provider),
        )
        .route(
            "/acme/dns-providers/{id}",
            delete(delete_dns_provider).put(update_dns_provider),
        )
        .route("/acme/dns-providers/{id}/records", post(dns_records))
        .route("/acme/orders", get(list_orders).post(create_order))
        .route("/acme/orders/{id}/renew", post(renew_order))
        .route("/acme/orders/{id}/deploy", post(deploy_order))
        .route("/acme/orders/{id}", delete(delete_order).put(update_policy))
}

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
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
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
    #[serde(default)]
    directory_url: String,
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
    let provider = req.provider.trim().to_ascii_lowercase();
    let directory = if provider == "custom" {
        let url = crate::http_client::public_endpoint(req.directory_url.trim())
            .map_err(|_| ApiError::bad_request("public HTTPS ACME directory required"))?;
        if url.scheme() != "https" || url.query().is_some() {
            return Err(ApiError::bad_request(
                "ACME requires HTTPS without credentials or query",
            ));
        }
        url.to_string()
    } else {
        directory_for_provider(&provider)
            .map_err(|e| ApiError::bad_request(e.to_string()))?
            .to_owned()
    };
    let use_eab = matches!(provider.as_str(), "zerossl" | "google")
        || (provider == "custom"
            && (!req.eab_kid.trim().is_empty() || !req.eab_hmac.trim().is_empty()));
    if req.eab_kid.len() > 1024 || req.eab_hmac.len() > 4096 {
        return Err(ApiError::bad_request("invalid EAB credentials"));
    }
    if use_eab && (req.eab_kid.trim().is_empty() || req.eab_hmac.trim().is_empty()) {
        return Err(ApiError::bad_request("both EAB credentials required"));
    }
    let key = AcmeKey::generate().map_err(|e| ApiError::internal(e.to_string()))?;
    let now = Timestamp::now().as_second();
    let ip = client_ip(&headers);

    let id = crate::ops::run_audited(
        &state.db,
        "acme-accounts",
        crate::ops::Audit {
            scope: "certificate",
            action: "create",
            target: name,
            actor: &user.username,
            ip: &ip,
        },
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
                        if use_eab { req.eab_kid.trim() } else { "" },
                        if use_eab { req.eab_hmac.trim() } else { "" },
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
    let deleted = state
        .db
        .with_conn(|c| Ok(c.execute("DELETE FROM acme_accounts WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM acme_orders WHERE account_id=?1)", [id])?))?;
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
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct DnsProviderRequest {
    name: String,
    provider: String,
    #[serde(default = "empty_credentials")]
    credentials: Value,
}

fn empty_credentials() -> Value {
    json!({})
}

pub async fn create_dns_provider(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<DnsProviderRequest>,
) -> ApiResult {
    save_dns_provider(&state, None, req, &user.username, &headers)
}

pub async fn update_dns_provider(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<DnsProviderRequest>,
) -> ApiResult {
    save_dns_provider(&state, Some(id), req, &user.username, &headers)
}

fn save_dns_provider(
    state: &AppState,
    id: Option<i64>,
    req: DnsProviderRequest,
    actor: &str,
    headers: &HeaderMap,
) -> ApiResult {
    let action = if id.is_some() { "update" } else { "create" };
    let id = crate::acme::dns::accounts::save(
        state,
        id,
        req.name.trim(),
        &req.provider.trim().to_ascii_lowercase(),
        &req.credentials,
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "certificate",
        action,
        &format!("dns-provider#{id}"),
        actor,
        &client_ip(headers),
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
    let deleted = state
        .db
        .with_conn(|c| Ok(c.execute("DELETE FROM acme_dns_providers WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM acme_orders WHERE dns_provider_id=?1)", [id])?))?;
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

async fn dns_records(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    crate::http::extract::AdminSession(user): crate::http::extract::AdminSession,
    headers: HeaderMap,
    Json(req): Json<crate::acme::dns::records::Request>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target = format!("dns-provider#{id}");
    let action = req.action();
    let _lease = crate::ops::try_lock_resource("acme")
        .ok_or_else(|| ApiError::conflict("DNS or ACME operation in progress"))?;
    let (provider, creds) = state
        .db
        .with_conn(|c| crate::acme::dns::accounts::load(c, &state.layout, id))?;
    state.db.try_log_operation(
        "certificate",
        action,
        &target,
        &user.username,
        &ip,
        "requested",
    )?;
    let result = req.execute(&provider, &creds).await;
    state.db.try_log_operation(
        "certificate",
        action,
        &target,
        &user.username,
        &ip,
        if result.is_ok() { "success" } else { "failed" },
    )?;
    let mut response = ok_value(result.map_err(|_| {
        ApiError::bad_request("check DNS credentials, zone, record and permissions")
    })?)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn list_orders(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let now = Timestamp::now().as_second();
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "WITH bindings AS (
                SELECT json_extract(spec_json,'$.certificate_id') AS cert_id, json_group_array(primary_domain) AS domains
                FROM websites WHERE enabled=1 AND json_extract(spec_json,'$.certificate_id')>0 GROUP BY cert_id
             )
             SELECT o.id, o.certificate_id, o.account_id, a.name, o.dns_provider_id,
                    COALESCE(d.name, ''), o.domains_json, o.challenge_type, o.auto_renew,
                    o.renew_before_days, o.status, o.last_error, o.last_attempt_at,
                    COALESCE(cert.not_after, 0), o.created_at,
                    COALESCE(cert.not_before, 0), o.last_task_id, t.id, cert.source, COALESCE(b.domains, '[]'),
                    (SELECT json_group_array(json_extract(value, '$.domain')) FROM json_each(o.pending_sites)),
                    a.provider='letsencrypt_staging', COALESCE(cert.bound_panel,0),o.options_json,
                    CASE WHEN o.status='waiting_dns' THEN json_extract(o.manual_json,'$.records') END
             FROM acme_orders o
             JOIN acme_accounts a ON a.id = o.account_id
             LEFT JOIN acme_dns_providers d ON d.id = o.dns_provider_id
             LEFT JOIN certificates cert ON cert.id = o.certificate_id
             LEFT JOIN tasks t ON t.id=o.last_task_id
             LEFT JOIN bindings b ON b.cert_id=o.certificate_id
             ORDER BY o.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let dom_raw: String = r.get(6)?;
            let domains: Vec<String> = serde_json::from_str(&dom_raw).unwrap_or_default();
            let auto: bool = r.get(8)?;
            let managed = r.get::<_, Option<String>>(18)?.as_deref() == Some("acme");
            let expires: i64 = r.get(13)?;
            let next = if auto && managed {
                orders::eligible_at(r.get(15)?, expires, r.get(9)?, r.get(12)?)
            } else {
                None
            };
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "certificate_id": r.get::<_, i64>(1)?,
                "account_id": r.get::<_, i64>(2)?,
                "account_name": r.get::<_, String>(3)?,
                "dns_provider_id": r.get::<_, i64>(4)?,
                "dns_provider_name": r.get::<_, String>(5)?,
                "domains": domains,
                "challenge_type": r.get::<_, String>(7)?,
                "auto_renew": auto,
                "next_renewal": next,
                "options":serde_json::from_str::<Value>(&r.get::<_,String>(23)?).unwrap_or_default(),
                "records":r.get::<_,Option<String>>(24)?.and_then(|raw|serde_json::from_str::<Vec<Value>>(&raw).ok()).unwrap_or_default(),
                "staging": r.get::<_, bool>(21)?,
                "bound_panel": r.get::<_, bool>(22)?,
                "can_deploy": managed && r.get::<_, i64>(15)? <= now && expires > now,
                "bound_sites": serde_json::from_str::<Vec<String>>(&r.get::<_, String>(19)?).unwrap_or_default(),
                "pending_sites": serde_json::from_str::<Vec<String>>(&r.get::<_, String>(20)?).unwrap_or_default(),
                "last_task_id": r.get::<_, i64>(16)?,
                "task_id": r.get::<_, Option<i64>>(17)?,
                "renew_before_days": r.get::<_, i64>(9)?,
                "status": r.get::<_, String>(10)?,
                "last_error": r.get::<_, String>(11)?,
                "last_attempt_at": r.get::<_, i64>(12)?,
                "not_after": expires,
                "created_at": r.get::<_, i64>(14)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut response = ok_json(items)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
pub struct CreateAcmeOrderRequest {
    #[serde(default)]
    options: crate::acme::dns::resolver::Options,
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
    #[serde(default)]
    sites: Vec<deployment::Selection>,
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
    req.options
        .validate()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if !matches!(challenge.as_str(), "http01" | "dns01" | "manual_dns01") {
        return Err(ApiError::bad_request("invalid challenge_type"));
    }
    if req.domains.is_empty() || req.domains.len() > 32 {
        return Err(ApiError::bad_request("1 to 32 domains required"));
    }
    let mut normalized = Vec::new();
    for raw in &req.domains {
        let trimmed = raw.trim().to_ascii_lowercase();
        let domain = if let Some(rest) = trimmed.strip_prefix("*.") {
            if challenge == "http01" {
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
    validate_lead(req.renew_before_days)?;
    let dns = if challenge == "dns01" {
        req.dns_provider_id
    } else {
        0
    };
    let domains_json = serde_json::to_string(&normalized)?;
    let (id, job) = state
        .db
        .with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let present: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM acme_accounts WHERE id=?1)
              AND (?2=0 OR EXISTS(SELECT 1 FROM acme_dns_providers WHERE id=?2))",
                params![req.account_id, dns],
                |r| r.get(0),
            )?;
            anyhow::ensure!(present, "ACME account or DNS provider no longer exists");
            let pending = deployment::plan(&tx, &req.sites, &normalized)?;
            tx.execute(
                "INSERT INTO acme_orders (account_id, dns_provider_id, domains_json, challenge_type, auto_renew, renew_before_days, status, created_at, updated_at, pending_sites, options_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?7, ?8, ?9)",
                params![req.account_id, dns, domains_json, challenge, req.auto_renew && challenge!="manual_dns01", req.renew_before_days, now, pending,serde_json::to_string(&req.options)?],
            )?;
            let id = tx.last_insert_rowid();
            let job = if req.issue_now { Some(orders::reserve(&tx, id, 0, false)?) } else { None };
            tx.commit()?;
            Ok((id, job))
        })
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let task = job.map(|j| orders::dispatch(&state, j));
    state.db.log_operation(
        "certificate",
        "create",
        &format!("acme-order#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(
        json!({ "id":id, "task_id":task, "status":if req.issue_now {"issuing"} else {"pending"} }),
    )
}

#[derive(Deserialize)]
pub struct Attempt {
    #[serde(default)]
    verify_dns: bool,
    last_task_id: i64,
    #[serde(default)]
    sites: Vec<deployment::Selection>,
}

pub async fn renew_order(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Attempt>,
) -> ApiResult {
    start_attempt(&state, id, req, false, &user.username, &client_ip(&headers))
}

pub async fn deploy_order(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Attempt>,
) -> ApiResult {
    start_attempt(&state, id, req, true, &user.username, &client_ip(&headers))
}

fn start_attempt(
    state: &AppState,
    id: i64,
    req: Attempt,
    deploy: bool,
    actor: &str,
    ip: &str,
) -> ApiResult {
    let job = state
        .db
        .with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            if req.verify_dns {
                anyhow::ensure!(!deploy && tx.execute("UPDATE acme_orders SET status='pending' WHERE id=?1 AND last_task_id=?2 AND status='waiting_dns' AND challenge_type='manual_dns01' AND manual_json<>''",params![id,req.last_task_id])?==1,"DNS challenge changed");
            }
            let job = orders::reserve(&tx, id, req.last_task_id, deploy)?;
            if !req.sites.is_empty() {
                anyhow::ensure!(deploy, "select sites using the deployment action");
                let (domains, pending): (String, i64) = tx.query_row(
                    "SELECT domains_json,json_array_length(pending_sites) FROM acme_orders WHERE id=?1",
                    [id], |r| Ok((r.get(0)?,r.get(1)?)))?;
                anyhow::ensure!(pending == 0, "retry or cancel the pending deployment first");
                let names: Vec<String> = serde_json::from_str(&domains)?;
                let selected = deployment::plan(&tx, &req.sites, &names)?;
                tx.execute("UPDATE acme_orders SET pending_sites=?2 WHERE id=?1",params![id, selected])?;
            }
            tx.commit()?;
            Ok(job)
        })
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let task = orders::dispatch(state, job);
    state.db.log_operation(
        "certificate",
        if deploy { "acme.deploy" } else { "acme.issue" },
        &format!("acme-order#{id}"),
        actor,
        ip,
        "success",
    );
    ok_value(json!({"order_id":id,"task_id":task}))
}

fn validate_lead(days: i64) -> Result<(), ApiError> {
    if !(7..=60).contains(&days) {
        return Err(ApiError::bad_request(
            "renew_before_days must be between 7 and 60",
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct Policy {
    auto_renew: bool,
    renew_before_days: i64,
    previous_auto_renew: bool,
    previous_days: i64,
    last_task_id: i64,
    #[serde(default)]
    clear_pending: bool,
}

pub async fn update_policy(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Policy>,
) -> ApiResult {
    validate_lead(req.renew_before_days)?;
    let changed = state.db.with_conn(|c| {
        Ok(c.execute(
            "UPDATE acme_orders SET auto_renew=?2,renew_before_days=?3,updated_at=?4,
             pending_sites=CASE WHEN ?8 THEN '[]' ELSE pending_sites END
         WHERE id=?1 AND last_task_id=?5 AND auto_renew=?6 AND renew_before_days=?7 AND status NOT IN ('issuing','deploying') AND (?2=0 OR challenge_type<>'manual_dns01')",
            params![
                id,
                req.auto_renew,
                req.renew_before_days,
                Timestamp::now().as_second(),
                req.last_task_id,
                req.previous_auto_renew,
                req.previous_days,
                req.clear_pending
            ],
        )?)
    })?;
    if changed == 0 {
        return Err(ApiError::bad_request(
            "ACME order changed or is running. Refresh the list.",
        ));
    }
    state.db.log_operation(
        "certificate",
        "acme.policy",
        &format!("acme-order#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"id":id}))
}

pub async fn delete_order(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Query(req): Query<Attempt>,
) -> ApiResult {
    let deleted = state.db.with_conn(|c| {
        Ok(c.execute(
            "DELETE FROM acme_orders WHERE id=?1 AND last_task_id=?2 AND status NOT IN ('issuing','deploying')",
            params![id, req.last_task_id],
        )?)
    })?;
    if deleted == 0 {
        return Err(ApiError::bad_request(
            "ACME order changed or is running. Refresh the list.",
        ));
    }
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
