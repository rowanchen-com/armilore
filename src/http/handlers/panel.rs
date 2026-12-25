//! Panel health and version, access settings (listen address, entrance, TLS, bind domain)
//! and the panel certificate.

use crate::config::{VERSION, sanitize_entrance};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use crate::tls::{generate_self_signed_20y, write_pem_pair};
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub async fn health() -> ApiResult {
    ok_value(json!({
        "status": "ok",
        "version": VERSION,
        "runtime": "rust"
    }))
}

pub async fn version_info(State(state): State<AppState>) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    ok_value(json!({
        "version": VERSION,
        "latest": VERSION,
        "has_update": false,
        "runtime": format!("Rust ({})", std::env::consts::ARCH),
        "os": std::env::consts::OS,
        "dev_mode": state.dev_mode,
        "locale": cfg.locale,
        "release_notes": "Armilore v0.0.1 — Rust + React 19 + Tailwind CSS v4 + shadcn/ui."
    }))
}

pub async fn get_panel_access(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    let cert_exists = state.layout.panel_cert_path().exists();
    ok_json(json!({
        "listen": cfg.listen,
        "entrance": cfg.entrance,
        "tls_enabled": cfg.tls_enabled,
        "bind_domain_enabled": cfg.bind_domain_enabled,
        "bind_domain": cfg.bind_domain,
        "cert_mode": cfg.cert_mode,
        "cert_ready": cert_exists,
        "dev_mode": state.dev_mode
    }))
}

#[derive(Deserialize)]
pub struct UpdatePanelAccessRequest {
    listen: Option<String>,
    entrance: Option<String>,
    tls_enabled: Option<bool>,
    bind_domain_enabled: Option<bool>,
    bind_domain: Option<String>,
}

/// Validates every field before saving anything. The entrance and bind domain apply at
/// once; a new listen address or TLS setting needs a restart.
pub async fn update_panel_access(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UpdatePanelAccessRequest>,
) -> ApiResult {
    let mut restart_required = false;
    let updated = {
        let mut guard = state
            .config
            .write()
            .map_err(|_| ApiError::internal("config lock"))?;
        let mut cfg = guard.clone();
        if let Some(listen) = req.listen {
            let trimmed = listen.trim();
            if !trimmed.is_empty() && trimmed != cfg.listen {
                let addr = trimmed
                    .parse::<std::net::SocketAddr>()
                    .map_err(|_| ApiError::bad_request("invalid listen address"))?;
                if addr.port() == 0 || (state.dev_mode && !addr.ip().is_loopback()) {
                    return Err(ApiError::bad_request("invalid listen address"));
                }
                cfg.listen = trimmed.to_string();
                restart_required = true;
            }
        }
        if let Some(ent) = req.entrance {
            let clean = sanitize_entrance(&ent);
            if clean != ent.trim().trim_matches('/') || !(6..=64).contains(&clean.len()) {
                return Err(ApiError::bad_request("invalid entrance"));
            }
            if clean != cfg.entrance {
                cfg.entrance = clean;
            }
        }
        if let Some(tls) = req.tls_enabled
            && tls != cfg.tls_enabled
        {
            cfg.tls_enabled = tls;
            restart_required = true;
        }
        if let Some(b_en) = req.bind_domain_enabled {
            cfg.bind_domain_enabled = b_en;
        }
        if let Some(bd) = req.bind_domain {
            cfg.bind_domain = bd.trim().to_string();
        }
        if cfg.bind_domain_enabled && !valid_bind_domain(&cfg.bind_domain) {
            return Err(ApiError::bad_request("invalid domain"));
        }
        if !state.dev_mode {
            cfg.save(&state.layout.config_path())?;
        }
        *guard = cfg.clone();
        cfg
    };

    state.db.log_operation(
        "panel",
        "access_update",
        &updated.entrance,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({
        "config": updated,
        "restart_required": restart_required
    }))
}

/// A DNS name of at most 253 bytes whose labels are 1–63 ASCII letters, digits or inner
/// hyphens.
fn valid_bind_domain(domain: &str) -> bool {
    !domain.is_empty()
        && domain.len() <= 253
        && !domain.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

#[derive(Deserialize)]
pub struct PanelCertAction {
    action: String,
    #[serde(default)]
    hosts: Vec<String>,
    #[serde(default)]
    cert_pem: String,
    #[serde(default)]
    key_pem: String,
}

/// `regenerate_self_signed` or `upload`. The listener keeps its certificate until restart.
pub async fn manage_panel_cert(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<PanelCertAction>,
) -> ApiResult {
    let cert_path = state.layout.panel_cert_path();
    let key_path = state.layout.panel_key_path();
    match req.action.as_str() {
        "regenerate_self_signed" => {
            let snap = state.telemetry.snapshot();
            let mut hosts = snap.host.ips;
            hosts.extend(req.hosts);
            let cert = generate_self_signed_20y(&hosts)?;
            write_pem_pair(&cert_path, &key_path, &cert.cert_pem, &cert.key_pem)
                .map_err(|e| ApiError::internal(e.to_string()))?;
            if let Ok(mut cfg) = state.config.write() {
                cfg.cert_mode = "self_signed".to_string();
                let _ = cfg.save(&state.layout.config_path());
            }
            state.db.log_operation(
                "panel",
                "cert_regenerate",
                "self_signed_20y",
                &user.username,
                &client_ip(&headers),
                "success",
            );
            ok_value(json!({
                "fingerprint": cert.fingerprint,
                "not_after": cert.not_after,
                "sans": cert.sans,
                "restart_required": true
            }))
        }
        "upload" => {
            if !req.cert_pem.contains("BEGIN CERTIFICATE") || !req.key_pem.contains("PRIVATE KEY") {
                return Err(ApiError::bad_request(
                    "valid PEM certificate and private key are required",
                ));
            }
            write_pem_pair(
                &cert_path,
                &key_path,
                req.cert_pem.trim(),
                req.key_pem.trim(),
            )
            .map_err(|e| ApiError::internal(e.to_string()))?;
            if let Ok(mut cfg) = state.config.write() {
                cfg.cert_mode = "custom".to_string();
                let _ = cfg.save(&state.layout.config_path());
            }
            state.db.log_operation(
                "panel",
                "cert_upload",
                "custom",
                &user.username,
                &client_ip(&headers),
                "success",
            );
            ok_value(json!({ "uploaded": true, "restart_required": true }))
        }
        _ => Err(ApiError::bad_request("unsupported cert action")),
    }
}
