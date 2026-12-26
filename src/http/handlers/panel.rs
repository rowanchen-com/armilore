//! Panel health and version, access settings (listen address, entrance, TLS, bind domain)
//! and the panel certificate.

use crate::config::{BUILD_CHANNEL, BUILD_ID, BUILD_SHA, BUILD_TIME, VERSION, sanitize_entrance};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::net_http::{self, HttpRequest};
use crate::state::AppState;
use crate::tls::{generate_self_signed_20y, write_pem_pair};
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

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
        if !state.dev_mode {
            next.save(&state.layout.config_path())?;
        }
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

pub async fn version_info(State(state): State<AppState>) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    ok_value(json!({
        "version": VERSION,
        "channel": BUILD_CHANNEL,
        "build_id": BUILD_ID,
        "commit": BUILD_SHA,
        "built_at": BUILD_TIME,
        "runtime": format!("Rust ({})", std::env::consts::ARCH),
        "os": std::env::consts::OS,
        "dev_mode": state.dev_mode,
        "locale": cfg.locale,
        "release_notes": format!("Armilore v{VERSION} — Rust + React 19 + Tailwind CSS v4 + shadcn/ui.")
    }))
}

// Only an explicit, authenticated check contacts GitHub. A failed request never
// implies the binary is current, and the server never executes a downloaded file.
pub async fn check_version(_: AuthUser) -> ApiResult {
    let endpoint = match BUILD_CHANNEL {
        "stable" => "latest",
        _ => return Err(ApiError::bad_request("No release channel for local builds")),
    };
    let mut request = HttpRequest::new(
        "GET",
        format!("https://api.github.com/repos/rowanchen-com/armilore/releases/{endpoint}"),
    );
    request.block_private_ips = true;
    request.max_response_bytes = 256 * 1024;
    request.timeout_secs = 5;
    let response =
        tokio::time::timeout(std::time::Duration::from_secs(8), net_http::send(&request))
            .await
            .map_err(|_| ApiError::internal("Release check timed out"))??;
    let invalid = || ApiError::internal("Release metadata is unavailable");
    if response.status != 200 {
        return Err(invalid());
    }
    let release: serde_json::Value =
        serde_json::from_slice(&response.body).map_err(|_| invalid())?;
    let tag = release["tag_name"].as_str().ok_or_else(invalid)?;
    if release["draft"].as_bool() != Some(false) || release["prerelease"].as_bool() != Some(false) {
        return Err(invalid());
    }
    let latest = tag.strip_prefix('v').ok_or_else(invalid)?;
    let parts = |version: &str| -> Option<[u64; 3]> {
        let mut iter = version.split('.');
        let numbers = [
            iter.next()?.parse().ok()?,
            iter.next()?.parse().ok()?,
            iter.next()?.parse().ok()?,
        ];
        iter.next().is_none().then_some(numbers)
    };
    let available = parts(latest).ok_or_else(invalid)?;
    let installed = parts(VERSION).ok_or_else(invalid)?;
    let body = release["body"].as_str().unwrap_or_default();
    let build = body.lines().find_map(|line| {
        let fields = line
            .trim()
            .strip_prefix("<!-- armilore-build ")?
            .strip_suffix(" -->")?
            .split_whitespace()
            .collect::<Vec<_>>();
        let [version, run, sha] = fields.as_slice() else {
            return None;
        };
        if *version != latest || sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some((run.parse::<u64>().ok()?, *sha))
    });
    let newer_build = build
        .zip(BUILD_ID.and_then(|id| id.parse::<u64>().ok()))
        .is_some_and(|((run, _), current)| run > current);
    let notes = body
        .lines()
        .take_while(|line| line.trim() != "<!-- armilore-downloads -->")
        .filter(|line| {
            !line.trim().starts_with("<!-- armilore-build ")
                && !line.starts_with("Linux amd64 / arm64 · [Build #")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let downloads = release["assets"].as_array().into_iter().flatten();
    // A refreshed build keeps the original GitHub release date.
    let published_at = downloads
        .clone()
        .find(|asset| asset["name"] == "SHA256SUMS.txt")
        .and_then(|asset| asset["updated_at"].as_str())
        .filter(|_| build.is_some())
        .or_else(|| release["published_at"].as_str());
    let assets = downloads
        .filter_map(|asset| {
            let name = asset["name"].as_str()?;
            matches!(
                name,
                "armilore-linux-amd64" | "armilore-linux-arm64" | "install.sh" | "SHA256SUMS.txt"
            )
            .then(|| json!({"name":name,"size":asset["size"],"digest":asset["digest"]}))
        })
        .collect::<Vec<_>>();
    ok_value(json!({
        "latest": latest,
        "build_id": build.map(|(run,_)|run.to_string()),
        "commit":build.map(|(_,sha)|sha),
        "has_update": available>installed || (available==installed && newer_build),
        "published_at":published_at,
        "notes":notes.trim(),
        "assets":assets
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
