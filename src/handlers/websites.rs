use crate::handlers::{ApiError, ApiResult, client_ip, ok_json, ok_value, require_admin, require_auth};
use crate::state::AppState;
use crate::tls::generate_self_signed_20y;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

pub async fn list_websites(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at
             FROM websites ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let spec_raw: String = r.get(7)?;
            let spec: serde_json::Value = serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({}));
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "primary_domain": r.get::<_, String>(2)?,
                "provider": r.get::<_, String>(3)?,
                "site_type": r.get::<_, String>(4)?,
                "enabled": r.get::<_, i64>(5)? != 0,
                "remark": r.get::<_, String>(6)?,
                "spec": spec,
                "created_at": r.get::<_, i64>(8)?,
                "updated_at": r.get::<_, i64>(9)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveWebsiteRequest {
    pub id: Option<i64>,
    pub name: String,
    pub primary_domain: String,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_site_type")]
    pub site_type: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub remark: String,
    #[serde(default)]
    pub spec: serde_json::Value,
}

fn default_provider() -> String {
    "nginx".into()
}
fn default_site_type() -> String {
    "static".into()
}
fn default_true() -> bool {
    true
}

pub async fn save_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SaveWebsiteRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let domain = req.primary_domain.trim().to_lowercase();
    if domain.is_empty() {
        return Err(ApiError::bad_request("primary_domain is required"));
    }
    let name = if req.name.trim().is_empty() {
        domain.clone()
    } else {
        req.name.trim().to_string()
    };
    let spec_json = serde_json::to_string(&req.spec).unwrap_or_else(|_| "{}".into());
    let now = Utc::now().timestamp();

    let id = state.db.with_conn(|c| {
        if let Some(id) = req.id {
            c.execute(
                "UPDATE websites SET name=?1, primary_domain=?2, provider=?3, site_type=?4, enabled=?5, remark=?6, spec_json=?7, updated_at=?8 WHERE id=?9",
                params![name, domain, req.provider, req.site_type, if req.enabled { 1 } else { 0 }, req.remark, spec_json, now, id],
            )?;
            Ok(id)
        } else {
            c.execute(
                "INSERT INTO websites (name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![name, domain, req.provider, req.site_type, if req.enabled { 1 } else { 0 }, req.remark, spec_json, now],
            )?;
            Ok(c.last_insert_rowid())
        }
    })?;

    state.db.log_operation("website", "save", &domain, &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id }))
}

pub async fn toggle_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE websites SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END, updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        Ok(())
    })?;
    state.db.log_operation("website", "toggle", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id }))
}

pub async fn delete_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    state.db.with_conn(|c| {
        c.execute("DELETE FROM websites WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("website", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}

pub async fn preview_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let row: Option<(String, String, String, String)> = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT primary_domain, provider, site_type, spec_json FROM websites WHERE id = ?1")?;
        let mut rows = stmt.query(params![id])?;
        if let Some(r) = rows.next()? {
            Ok(Some((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        } else {
            Ok(None)
        }
    })?;
    let Some((domain, provider, site_type, spec_raw)) = row else {
        return Err(ApiError::not_found("website not found"));
    };
    let spec: serde_json::Value = serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({}));
    let root = spec.get("root").and_then(|v| v.as_str()).unwrap_or("/opt/armilore/sites");
    let upstream = spec.get("proxy_pass").and_then(|v| v.as_str()).unwrap_or("http://127.0.0.1:3000");

    let config = if provider == "caddy" {
        if site_type == "proxy" {
            format!("{domain} {{\n    reverse_proxy {upstream}\n}}\n")
        } else {
            format!("{domain} {{\n    root * {root}/{domain}\n    file_server\n}}\n")
        }
    } else if site_type == "proxy" {
        format!(
            "server {{\n    listen 80;\n    server_name {domain};\n\n    location / {{\n        proxy_pass {upstream};\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n    }}\n}}\n"
        )
    } else {
        format!(
            "server {{\n    listen 80;\n    server_name {domain};\n    root {root}/{domain};\n    index index.html index.htm;\n\n    location / {{\n        try_files $uri $uri/ /index.html;\n    }}\n}}\n"
        )
    };

    ok_value(json!({ "provider": provider, "config": config }))
}

pub async fn list_certificates(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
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
    pub name: String,
    #[serde(default = "default_cert_source")]
    pub source: String, // "self_signed" | "manual"
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(default)]
    pub cert_pem: String,
    #[serde(default)]
    pub key_pem: String,
}

fn default_cert_source() -> String {
    "self_signed".into()
}

pub async fn create_certificate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateCertificateRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::bad_request("certificate name required"));
    }
    let now = Utc::now().timestamp();

    let (source, domains, issuer, fingerprint, not_after, cert_pem, key_pem) = match req.source.as_str() {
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
                return Err(ApiError::bad_request("valid PEM certificate and private key required"));
            }
            let fp = hex::encode(Sha256::digest(req.cert_pem.as_bytes()));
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
        _ => return Err(ApiError::bad_request("supported sources: self_signed, manual")),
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

    state.db.log_operation("certificate", "create", name, &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id }))
}

pub async fn delete_certificate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let bound: i64 = state.db.with_conn(|c| {
        Ok(c.query_row("SELECT bound_panel FROM certificates WHERE id = ?1", params![id], |r| r.get(0)).unwrap_or(0))
    })?;
    if bound != 0 {
        return Err(ApiError::bad_request("cannot delete certificate currently bound to panel"));
    }
    state.db.with_conn(|c| {
        c.execute("DELETE FROM certificates WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("certificate", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}
