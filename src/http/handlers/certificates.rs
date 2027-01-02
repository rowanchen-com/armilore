//! Certificate inventory, administrator-only exports and binding management.

mod ca;
mod export;
mod import;
mod manage;
mod remove;

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use crate::tls::{SiteCertificate, site_certificate};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, header};
use jiff::Timestamp;
use rusqlite::params;
use serde_json::{Value, json};

pub(super) fn routes() -> axum::Router<AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route("/certificates/authorities", get(ca::list).post(ca::create))
        .route("/certificates/authorities/{id}", delete(ca::delete))
        .route(
            "/certificates/authorities/{id}/download",
            post(ca::download),
        )
        .route("/certificates", get(list_certificates).post(manage::create))
        .route("/certificates/self-signed", post(manage::self_signed))
        .route("/certificates/batch-delete", post(remove::batch))
        .route("/certificates/{id}/coverage", post(coverage))
        .route(
            "/certificates/{id}/publish",
            axum::routing::put(manage::publish),
        )
        .route("/certificates/{id}/detail", post(detail))
        .route("/certificates/{id}/download", post(export::download))
        .route("/certificates/{id}/apply-panel", post(manage::apply_panel))
        .route("/certificates/{id}/reissue", post(manage::reissue))
        .route(
            "/certificates/{id}",
            delete(remove::single).put(manage::update),
        )
}

async fn list_certificates(State(state): State<AppState>, AuthUser(user): AuthUser) -> ApiResult {
    ok_json(inventory(&state, user.is_admin(), None)?)
}

async fn detail(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let item = inventory(&state, true, Some(id))?
        .pop()
        .ok_or_else(|| ApiError::not_found("certificate not found"))?;
    state.db.try_log_operation(
        "certificate",
        "detail",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    )?;
    let mut response = ok_value(item)?;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// The leaf is authoritative, including for historical DN strings and uploads
/// whose stored domains were user labels. Never select keys on a list request.
fn inventory(state: &AppState, admin: bool, detail: Option<i64>) -> anyhow::Result<Vec<Value>> {
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "WITH bindings AS (
                SELECT json_extract(spec_json,'$.certificate_id') AS cert_id,
                       json_group_array(json_object('id',id,'name',name,'domain',primary_domain,'enabled',enabled)) AS sites
                FROM websites GROUP BY cert_id
             ), issued AS (
                SELECT certificate_id,max(id) AS order_id FROM acme_orders
                WHERE certificate_id>0 GROUP BY certificate_id
             )
             SELECT c.id,c.name,c.source,c.ca_id,c.description,c.issuer,c.fingerprint,c.not_before,c.not_after,c.domains_json,
                    c.bound_panel,c.created_at,c.cert_pem,
                    CASE WHEN ?1 AND ?2 IS NOT NULL THEN c.push_dir END AS push_dir,
                    CASE WHEN ?1 AND ?2 IS NOT NULL THEN c.post_hook END AS post_hook,CASE WHEN ?1 AND ?2 IS NOT NULL THEN c.key_pem END AS private_key,
                    coalesce(b.sites,'[]') AS sites,i.order_id IS NOT NULL AS bound_acme,
                    a.id AS account_id,a.name AS account_name,a.provider,d.name AS dns_provider_name,
                    o.id AS acme_order_id,o.challenge_type,o.auto_renew,o.status,o.last_error,o.last_task_id
             FROM certificates c LEFT JOIN bindings b ON b.cert_id=c.id
             LEFT JOIN issued i ON i.certificate_id=c.id
             LEFT JOIN acme_orders o ON ?1 AND o.id=i.order_id
             LEFT JOIN acme_accounts a ON a.id=o.account_id
             LEFT JOIN acme_dns_providers d ON d.id=o.dns_provider_id
             WHERE ?2 IS NULL OR c.id=?2 ORDER BY c.id DESC",
        )?;
        let mut rows = stmt.query(params![admin,detail])?;
        let mut items = Vec::new();
        while let Some(r) = rows.next()? {
            let id: i64 = r.get("id")?;
            let pem: String = r.get("cert_pem")?;
            let issuer: String = r.get("issuer")?;
            let leaf = match site_certificate(&pem) {
                Ok(leaf) => leaf,
                Err(_) => {
                    // Legacy imports could store user-entered labels. Preserve
                    // them for display, never as the SANs used by site selection.
                    let mut labels: Vec<String> = serde_json::from_str(&r.get::<_, String>("domains_json")?)
                        .unwrap_or_default();
                    let mut seen = std::collections::HashSet::new();
                    labels.retain(|name| !name.is_empty() && seen.insert(name.to_ascii_lowercase()));
                    let primary_domain = if labels.is_empty() {
                        String::new()
                    } else {
                        let first_dns = labels.iter().position(|name| name.parse::<std::net::IpAddr>().is_err());
                        labels.remove(first_dns.unwrap_or(0))
                    };
                    SiteCertificate {
                        primary_domain,
                        other_domains: labels,
                        issuer: issuer.clone(),
                        issuer_org: issuer.clone(),
                        fingerprint: r.get("fingerprint")?,
                        not_before: r.get("not_before")?,
                        not_after: r.get("not_after")?,
                        ..SiteCertificate::default()
                    }
                },
            };
            let sites: Vec<Value> = serde_json::from_str(&r.get::<_, String>("sites")?)?;
            let panel: bool = r.get("bound_panel")?;
            let account_name: Option<String> = r.get("account_name")?;
            let provider: Option<String> = r.get("provider")?;
            let account = r.get::<_,Option<i64>>("account_id")?
                .map(|id| json!({"id":id,"name":account_name,"provider":provider}));
            let staging = issuer.to_ascii_lowercase().contains("letsencrypt_staging")
                || provider.as_deref() == Some("letsencrypt_staging") || leaf.is_staging();
            let mut item = json!({
                "id": id, "name": r.get::<_,String>("name")?, "source": r.get::<_,String>("source")?,
                "description": r.get::<_,String>("description")?, "ca_id":r.get::<_,Option<i64>>("ca_id")?,
                "primary_domain":leaf.primary_domain,"other_domains":leaf.other_domains,"domains":leaf.domains,
                "issuer":leaf.issuer_org,"issuer_org":leaf.issuer_org,"issuer_dn":leaf.issuer,
                "issuer_cn":leaf.issuer_cn,"subject_cn":leaf.subject_cn,"subject_org":leaf.subject_org,
                "key_algorithm":leaf.key_algorithm,"fingerprint":leaf.fingerprint,
                "not_before":leaf.not_before,"not_after":leaf.not_after,"created_at":r.get::<_,i64>("created_at")?,
                "bound_panel":panel,"bound_sites":sites,"sites":sites,
                "bound_acme":r.get::<_,bool>("bound_acme")?, "acme_account":account,
                "acme_order_id":r.get::<_,Option<i64>>("acme_order_id")?,
                "challenge_type":r.get::<_,Option<String>>("challenge_type")?,
                "account_name":account_name, "dns_provider_name":r.get::<_,Option<String>>("dns_provider_name")?,
                "auto_renew":r.get::<_,Option<bool>>("auto_renew")?.unwrap_or_default(),
                "order_status":r.get::<_,Option<String>>("status")?,
                "last_error":r.get::<_,Option<String>>("last_error")?,
                "last_task_id":r.get::<_,Option<i64>>("last_task_id")?,
                "staging": staging,"server_time":now,
            });
            if admin && detail.is_some() {
                let paths = &state.layout;
                let path = |bound: bool, p: std::path::PathBuf| {
                    if bound { json!(p) } else { json!("") }
                };
                item["push_dir"]=r.get::<_,String>("push_dir")?.into();
                item["post_hook"]=r.get::<_,String>("post_hook")?.into();
                item["cert_pem"] = pem.into();
                item["key_pem"] = r.get::<_, String>("private_key")?.into();
                item["panel_cert_path"] = path(panel, paths.panel_cert_path());
                item["panel_key_path"] = path(panel, paths.panel_key_path());
                item["site_cert_path"] = path(!sites.is_empty(), paths.site_cert_dir().join(format!("site-{id}.pem")));
                item["site_key_path"] = path(!sites.is_empty(), paths.site_cert_dir().join(format!("site-{id}.key")));
            }
            items.push(item);
        }
        Ok(items)
    })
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
