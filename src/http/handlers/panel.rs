//! Panel health and version, access settings (listen address, entrance, TLS, bind domain)
//! and the panel certificate.

pub(crate) mod certificate;
mod policy;

use crate::auth::{SESSION_COOKIE, entrance_cookie, extract_cookie, sha256_hex};
use crate::config::{
    BUILD_CHANNEL, BUILD_ID, BUILD_SHA, BUILD_TIME, VERSION, valid_bind_domain, valid_entrance,
    valid_system_ip,
};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminSession, AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use crate::update::release::{self, Lookup};
use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, header};
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::get;

    axum::Router::new()
        .route("/health", get(health))
        .route("/panel/policy", get(policy::read).put(policy::save))
        .route("/panel/restart", axum::routing::post(policy::restart))
        .route("/panel/branding", get(branding).put(update_branding))
        .route("/panel/cache", get(panel_cache).put(update_panel_cache))
        .route("/version", get(version_info))
        .route("/version/check", get(check_version))
        .route("/version/upgrade", get(upgrade_status).post(upgrade_panel))
        .route(
            "/panel/access",
            get(get_panel_access).put(update_panel_access),
        )
        .route(
            "/panel/cert",
            get(certificate::current).post(certificate::manage),
        )
}

const PANEL_CACHE: &str = "panel_cache";

fn valid_panel_cache(settings: &Value) -> bool {
    let Some(fields) = settings.as_object() else {
        return false;
    };
    fields.len() == 5
        && ["tabs", "pagination", "refresh", "search"]
            .iter()
            .all(|key| fields.get(*key).is_some_and(Value::is_boolean))
        && matches!(
            fields.get("duration").and_then(Value::as_str),
            Some("24h" | "week" | "month" | "forever")
        )
}

async fn panel_cache(State(state): State<AppState>, _: AuthUser) -> ApiResult {
    let Some(raw) = state.db.get_setting(PANEL_CACHE)? else {
        return ok_value(json!({
            "tabs": true,
            "pagination": true,
            "refresh": true,
            "search": false,
            "duration": "24h"
        }));
    };
    let settings = serde_json::from_str::<Value>(&raw)
        .ok()
        .filter(valid_panel_cache)
        .ok_or_else(|| ApiError::internal("invalid panel cache settings"))?;
    ok_value(settings)
}

async fn update_panel_cache(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(settings): Json<Value>,
) -> ApiResult {
    if !valid_panel_cache(&settings) {
        return Err(ApiError::bad_request("invalid panel cache settings"));
    }
    let value = settings.to_string();
    state.db.set_setting(PANEL_CACHE, &value)?;
    state.db.log_operation(
        "panel",
        "cache",
        &value,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(settings)
}

#[derive(Deserialize)]
pub struct Branding {
    name: String,
    logo: String,
}

pub async fn branding(State(state): State<AppState>) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    ok_value(json!({"name":cfg.panel_name, "logo":cfg.panel_logo}))
}

pub async fn update_branding(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(input): Json<Branding>,
) -> ApiResult {
    use base64::Engine;
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request("Invalid panel name"));
    }
    if !input.logo.is_empty() {
        let invalid = || ApiError::bad_request("Expected a PNG logo up to 256 x 256");
        let encoded = input
            .logo
            .strip_prefix("data:image/png;base64,")
            .ok_or_else(invalid)?;
        if encoded.len() > 384 * 1024 {
            return Err(invalid());
        }
        let png = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| invalid())?;
        if !png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            || png.len() < 24
            || !png[16..24]
                .as_chunks::<4>()
                .0
                .iter()
                .all(|&n| (1..=256).contains(&u32::from_be_bytes(n)))
        {
            return Err(invalid());
        }
    }
    {
        let mut config = state
            .config
            .write()
            .map_err(|_| ApiError::internal("config lock"))?;
        let mut next = config.clone();
        next.panel_name = name.to_owned();
        next.panel_logo = input.logo;
        next.save(&state.layout.config_path())?;
        *config = next;
    }
    state.db.log_operation(
        "panel",
        "branding",
        name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    branding(State(state)).await
}

pub async fn health() -> ApiResult {
    ok_value(json!({
        "status": "ok",
        "version": VERSION,
        "runtime": "rust"
    }))
}

fn can_upgrade() -> bool {
    BUILD_CHANNEL == "stable"
}

pub async fn version_info(State(state): State<AppState>) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    ok_value(json!({
        "version": VERSION,
        "channel": BUILD_CHANNEL,
        "can_upgrade": can_upgrade(),
        "build_id": BUILD_ID,
        "commit": BUILD_SHA,
        "built_at": BUILD_TIME,
        "runtime": format!("Rust ({})", std::env::consts::ARCH),
        "os": std::env::consts::OS,
        "arch":std::env::consts::ARCH,
        "locale": cfg.locale
    }))
}

#[derive(Deserialize)]
pub struct VersionCheck {
    #[serde(default)]
    refresh: bool,
}

pub async fn check_version(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(check): Query<VersionCheck>,
) -> ApiResult {
    if BUILD_CHANNEL != "stable" {
        return Err(ApiError::bad_request("No release channel for local builds"));
    }
    let lookup = if user.is_admin() && check.refresh {
        Lookup::Refresh
    } else {
        Lookup::Cached
    };
    let release = release::latest(lookup, state.outbound_proxy()?).await?;
    let mut result = json!(release);
    if user.is_admin()
        && let Some(target) = release.target
        && crate::host::distro::detect().supported
    {
        let space = state
            .db
            .with_conn(|db| crate::update::space::estimate(&state.layout, db, Some(target.size)))?;
        result["space"] = json!(space);
    }
    ok_value(result)
}

pub async fn upgrade_status(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let mut status = crate::update::status(&state)?;
    if status["running"] != true {
        status["host_supported"] = json!(crate::host::distro::detect().supported);
        status["running_tasks"] = json!(state.db.with_conn(crate::tasks::running_count)?);
        let cfg = state
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock"))?;
        status["restart_required"] = json!(state.restart_required(&cfg));
    }
    ok_value(status)
}

pub async fn upgrade_panel(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(target): Json<release::Target>,
) -> ApiResult {
    if !can_upgrade() {
        return Err(ApiError::forbidden(
            "A stable Linux installation and administrator session are required",
        ));
    }
    crate::host::distro::ensure_supported().map_err(|e| ApiError::bad_request(e.to_string()))?;
    let ip = client_ip(&headers);
    super::finish_change(async move {
        let guard = lock_access_change(&state)?;
        // A failed preflight definitely did not queue the installer. Report
        // that conflict so the client need not watch for a missing job.
        let current = release::latest(Lookup::Revalidate, state.outbound_proxy()?)
            .await
            .map_err(|e| ApiError::conflict(e.to_string()))?;
        if current.target.as_ref() != Some(&target) {
            return Err(ApiError::conflict("panel update has changed"));
        }
        {
            let cfg = state
                .config
                .read()
                .map_err(|_| ApiError::internal("config lock"))?;
            if state.restart_required(&cfg) {
                return Err(ApiError::conflict("panel listener change pending"));
            }
        }
        let id = crate::update::start(&state, target, &user.username, &ip, guard)
            .await
            .map_err(|e| ApiError::conflict(e.to_string()))?;
        ok_value(json!({"id":id}))
    })
    .await
}

// Cover both the request's release check and the detached installer. A port,
// entrance or TLS edit during either phase can strand the reconnecting browser.
fn lock_access_change(state: &AppState) -> Result<crate::update::AccessGuard, ApiError> {
    crate::update::lock_access_change(state).map_err(|e| ApiError::conflict(e.to_string()))
}

pub async fn get_panel_access(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    let cert_exists =
        state.layout.panel_cert_path().is_file() && state.layout.panel_key_path().is_file();
    ok_json(json!({
        "listen": cfg.listen,
        "entrance": cfg.entrance,
        "tls_enabled": cfg.tls_enabled,
        "bind_domain_enabled": cfg.bind_domain_enabled,
        "bind_domain": cfg.bind_domain,
        "system_ip": cfg.system_ip,
        "cert_mode": cfg.cert_mode,
        "cert_ready": cert_exists,
        "restart_required": state.restart_required(&cfg)
    }))
}

#[derive(Deserialize)]
pub struct UpdatePanelAccessRequest {
    listen: Option<String>,
    entrance: Option<String>,
    tls_enabled: Option<bool>,
    bind_domain_enabled: Option<bool>,
    bind_domain: Option<String>,
    system_ip: Option<String>,
}

/// Validates every field before saving anything. The entrance and bind domain apply at
/// once; a new listen address or TLS setting needs a restart.
pub async fn update_panel_access(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<UpdatePanelAccessRequest>,
) -> ApiResult {
    let _guard = lock_access_change(&state)?;
    let (updated, entrance_changed) = {
        let mut guard = state
            .config
            .write()
            .map_err(|_| ApiError::internal("config lock"))?;
        let mut cfg = guard.clone();
        if let Some(listen) = req.listen {
            let trimmed = listen.trim();
            if trimmed != cfg.listen {
                let addr = trimmed
                    .parse::<std::net::SocketAddr>()
                    .map_err(|_| ApiError::bad_request("invalid listen address"))?;
                if addr.port() == 0 {
                    return Err(ApiError::bad_request("invalid listen address"));
                }
                cfg.listen = trimmed.to_string();
            }
        }
        if let Some(ent) = req.entrance {
            let clean = ent.trim().trim_matches('/');
            if !valid_entrance(clean) {
                return Err(ApiError::bad_request("invalid entrance"));
            }
            cfg.entrance = clean.to_owned();
        }
        if let Some(tls) = req.tls_enabled {
            cfg.tls_enabled = tls;
        }
        if let Some(b_en) = req.bind_domain_enabled {
            cfg.bind_domain_enabled = b_en;
        }
        if let Some(bd) = req.bind_domain {
            cfg.bind_domain = bd.trim().to_string();
        }
        if let Some(ip) = req.system_ip {
            if !valid_system_ip(&ip) {
                return Err(ApiError::bad_request("invalid system IP"));
            }
            cfg.system_ip = ip;
        }
        if cfg.bind_domain_enabled && !valid_bind_domain(&cfg.bind_domain) {
            return Err(ApiError::bad_request("invalid domain"));
        }
        if cfg.cert_mode == "custom"
            && cfg.tls_enabled
            && (!guard.tls_enabled
                || (cfg.bind_domain_enabled
                    && (!guard.bind_domain_enabled || cfg.bind_domain != guard.bind_domain)))
        {
            let names = if cfg.bind_domain_enabled {
                std::slice::from_ref(&cfg.bind_domain)
            } else {
                &[]
            };
            crate::tls::panel::current_pair(&state.layout, names)
                .map_err(|e| ApiError::bad_request(format!("panel certificate: {e}")))?;
        }
        let entrance_changed = cfg.entrance != guard.entrance;
        let path = state.layout.config_path();
        if entrance_changed {
            // A live session also opens the gate. Keep only the requesting
            // administrator's session, and roll back revocation if saving fails.
            let session = extract_cookie(&headers, SESSION_COOKIE)
                .ok_or_else(|| ApiError::forbidden("session required"))?;
            state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                tx.execute(
                    "DELETE FROM sessions WHERE token<>?1",
                    [sha256_hex(session)],
                )?;
                cfg.save(&path)?;
                if let Err(err) = tx.commit() {
                    guard.save(&path)?;
                    return Err(err.into());
                }
                Ok(())
            })?;
        } else {
            cfg.save(&path)?;
        }
        *guard = cfg.clone();
        (cfg, entrance_changed)
    };

    let target = if updated.system_ip.is_empty() {
        format!("{} · system_ip=auto", updated.listen)
    } else {
        format!("{} · system_ip={}", updated.listen, updated.system_ip)
    };
    state.db.log_operation(
        "panel",
        "access_update",
        &target,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    let mut response = ok_value(json!({
        "config": updated,
        "restart_required": state.restart_required(&updated)
    }))?;
    if entrance_changed {
        response.headers_mut().append(
            header::SET_COOKIE,
            entrance_cookie(
                &updated.entrance,
                crate::http::middleware::secure(&state, &headers),
            ),
        );
    }
    Ok(response)
}
