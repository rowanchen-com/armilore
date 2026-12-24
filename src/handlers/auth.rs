use crate::auth::{
    SESSION_COOKIE, create_session, delete_session, extract_cookie, hash_password, verify_password,
};
use crate::config::{VERSION, sanitize_entrance};
use crate::handlers::{ApiError, ApiResult, client_ip, ok_json, ok_value, require_admin, require_auth};
use crate::state::AppState;
use crate::tls::generate_self_signed_20y;
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::IntoResponse;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::fs;
use totp_rs::{Algorithm, Secret, TOTP};

pub async fn health() -> ApiResult {
    ok_value(json!({
        "status": "ok",
        "version": VERSION,
        "runtime": "rust"
    }))
}

pub async fn version_info(State(state): State<AppState>) -> ApiResult {
    let cfg = state.config.read().map_err(|_| ApiError::internal("config lock"))?;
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

#[derive(Deserialize)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub code: String,
}

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> ApiResult {
    let username = req.username.trim();
    let client=client_ip(&headers);
    let now=Utc::now().timestamp();
    if req.password.len()>1024||username.len()>100||req.code.len()>128{return Err(ApiError::unauthorized("invalid credentials"));}
    let attempt=state.db.with_conn(|c|{
        c.execute("DELETE FROM login_failures WHERE at<=?1",[now-60])?;
        let n:i64=c.query_row("SELECT COUNT(*) FROM login_failures WHERE ip=?1",[&client],|r|r.get(0))?;
        if n>=10{return Ok(None)}
        c.execute("INSERT INTO login_failures(ip,at) VALUES(?1,?2)",params![client,now])?;
        Ok(Some(c.last_insert_rowid()))
    })?;
    let Some(attempt)=attempt else{return Err(ApiError{status:StatusCode::TOO_MANY_REQUESTS,message:"Too many attempts. Retry in one minute.".into()})};
    if username.is_empty() || req.password.is_empty() {
        return Err(ApiError::bad_request("username and password required"));
    }

    let row: Option<(i64, String, String, String, i64, i64, String)> = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, username, password_hash, role, enabled, mfa_enabled, mfa_secret
             FROM users WHERE username = ?1",
        )?;
        let mut rows = stmt.query(params![username])?;
        if let Some(r) = rows.next()? {
            Ok(Some((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            )))
        } else {
            Ok(None)
        }
    })?;

    let Some((user_id, uname, hash, role, enabled, mfa_enabled, mfa_secret)) = row else {
        return Err(ApiError::unauthorized("invalid username or password"));
    };

    if enabled == 0 {
        return Err(ApiError::forbidden("account disabled"));
    }

    let candidate=req.password.clone();
    let expected=hash.clone();
    if !tokio::task::spawn_blocking(move||verify_password(&candidate,&expected)).await.map_err(|e|ApiError::internal(e.to_string()))? {
        return Err(ApiError::unauthorized("invalid username or password"));
    }

    if mfa_enabled!=0 && mfa_secret.is_empty(){return Err(ApiError::forbidden("MFA configuration unavailable"));}
    if mfa_enabled != 0 && !mfa_secret.is_empty() {
        let code = req.code.trim();
        if code.is_empty() {
            return Ok((
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "data": { "mfa_required": true }
                })),
            )
                .into_response());
        }
        if !verify_totp_code(&mfa_secret, &uname, code) {
            return Err(ApiError::unauthorized("invalid verification code"));
        }
    }

    let ip = client_ip(&headers);
    let token = create_session(&state.db,user_id,&ip,&hash,&mfa_secret,attempt)?;
    state.db.log_operation("auth", "login", &uname, &uname, &ip, "success");

    let tls_enabled = state.tls_active;
    let secure_flag = if tls_enabled { "; Secure" } else { "" };
    let cookie = format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800{secure_flag}"
    );

    let mut resp = (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "data": {
                "mfa_required": false,
                "user": {
                    "id": user_id,
                    "username": uname,
                    "role": role,
                    "mfa_enabled": mfa_enabled != 0
                }
            }
        })),
    )
        .into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    Ok(resp)
}

pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    if let Some(token) = extract_cookie(&headers, SESSION_COOKIE) {
        let _ = delete_session(&state.db, &token);
    }
    let cookie = format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
    let mut resp = (StatusCode::OK, Json(json!({ "ok": true, "data": {} }))).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, val);
    }
    Ok(resp)
}

pub async fn session_info(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_auth(&state, &headers)?;
    let cfg = state.config.read().map_err(|_| ApiError::internal("config lock"))?;
    ok_value(json!({
        "user": user,
        "version": VERSION,
        "entrance": cfg.entrance,
        "tls_enabled": cfg.tls_enabled,
        "dev_mode": state.dev_mode,
        "locale": cfg.locale
    }))
}

#[derive(Deserialize)]
pub struct PasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

pub async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PasswordRequest>,
) -> ApiResult {
    let user = require_auth(&state, &headers)?;
    if user.id==0{return Err(ApiError::forbidden("session required"));}
    if req.new_password.chars().count()<12 || req.new_password.len()>256 || req.new_password.trim().is_empty(){
        return Err(ApiError::bad_request("password must be at least 12 characters and at most 256 bytes"));
    }
    let current_hash: String = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT password_hash FROM users WHERE id = ?1")?;
        Ok(stmt.query_row(params![user.id], |r| r.get(0))?)
    })?;
    if !verify_password(&req.current_password, &current_hash) {
        return Err(ApiError::unauthorized("current password is incorrect"));
    }
    let new_hash = hash_password(&req.new_password)?;
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        let tx=c.unchecked_transaction()?;
        let updated=tx.execute("UPDATE users SET password_hash=?1,updated_at=?2 WHERE id=?3 AND password_hash=?4",params![new_hash,now,user.id,current_hash])?;
        anyhow::ensure!(updated==1,"Account changed");
        tx.execute("DELETE FROM sessions WHERE user_id=?1",[user.id])?;
        tx.execute("DELETE FROM mcp_keys WHERE member_id=?1",[user.id])?;
        tx.execute("DELETE FROM pending_mfa WHERE user_id=?1",[user.id])?;
        tx.commit()?;
        Ok(())
    })?;
    if user.is_admin(){let _=fs::remove_file(state.layout.conf_dir.join("initial-login.txt"));}
    state.db.log_operation("auth", "password", &user.username, &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "updated": true }))
}

pub async fn mfa_status(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_auth(&state, &headers)?;
    ok_value(json!({
        "enabled": user.mfa_enabled
    }))
}

#[derive(Deserialize)]
pub struct MfaActionRequest {
    pub action: String,
    #[serde(default)]
    pub secret: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub password: String,
}

pub async fn mfa_action(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<MfaActionRequest>,
) -> ApiResult {
    let user = require_auth(&state, &headers)?;
    let session=extract_cookie(&headers,SESSION_COOKIE).ok_or_else(||ApiError::forbidden("session required"))?;
    let digest=crate::auth::sha256_hex(&session);
    if user.id==0{return Err(ApiError::forbidden("session required"));}
    let now=Utc::now().timestamp();
    match req.action.as_str() {
        "setup" if !user.mfa_enabled => {
            let hash:String=state.db.with_conn(|c|Ok(c.query_row("SELECT password_hash FROM users WHERE id=?1",[user.id],|r|r.get(0))?))?;
            if !verify_password(&req.password,&hash){return Err(ApiError::forbidden("password is incorrect"));}
            let secret = Secret::generate_secret();
            let encoded = secret.to_encoded().to_string();
            let totp = build_totp(&encoded, &user.username)?;
            let qr = totp.get_qr_base64().unwrap_or_default();
            state.db.with_conn(|c|{
              c.execute("INSERT OR REPLACE INTO pending_mfa(user_id,session_hash,secret,expires_at) VALUES(?1,?2,?3,?4)",params![user.id,digest,encoded,now+300])?;
              Ok(())
            })?;
            ok_value(json!({
                "secret": encoded,
                "otpauth_url": totp.get_url(),
                "qr_data_url": if qr.is_empty() { String::new() } else { format!("data:image/png;base64,{qr}") }
            }))
        }
        "enable" if !user.mfa_enabled => {
            let pending:bool=state.db.with_conn(|c|Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM pending_mfa WHERE user_id=?1 AND session_hash=?2 AND secret=?3 AND expires_at>?4)",params![user.id,digest,req.secret,now],|row|row.get(0))?))?;
            if !pending{return Err(ApiError::bad_request("MFA enrollment expired"));}
            if req.secret.trim().is_empty() || req.code.trim().is_empty() {
                return Err(ApiError::bad_request("secret and verification code required"));
            }
            if !verify_totp_code(req.secret.trim(), &user.username, req.code.trim()) {
                return Err(ApiError::bad_request("invalid verification code"));
            }
            let now = Utc::now().timestamp();
            state.db.with_conn(|c| {
                let tx=c.unchecked_transaction()?;
                anyhow::ensure!(tx.execute("DELETE FROM pending_mfa WHERE user_id=?1 AND session_hash=?2 AND secret=?3 AND expires_at>?4",params![user.id,digest,req.secret,now])?==1,"MFA enrollment expired");
                anyhow::ensure!(tx.execute("UPDATE users SET mfa_enabled=1,mfa_secret=?1,updated_at=?2 WHERE id=?3 AND mfa_enabled=0",params![req.secret,now,user.id])?==1,"MFA state changed");
                tx.execute("DELETE FROM sessions WHERE user_id=?1 AND token<>?2",params![user.id,digest])?;
                tx.commit()?;
                Ok(())
            })?;
            state.db.log_operation("auth", "mfa_enable", &user.username, &user.username, &client_ip(&headers), "success");
            ok_value(json!({ "enabled": true }))
        }
        "disable" if user.mfa_enabled => {
            let active:String=state.db.with_conn(|c|Ok(c.query_row("SELECT mfa_secret FROM users WHERE id=?1",[user.id],|r|r.get(0))?))?;
            if !verify_totp_code(&active,&user.username,req.code.trim()){return Err(ApiError::bad_request("invalid verification code"));}
            let hash: String = state.db.with_conn(|c| {
                let mut stmt = c.prepare("SELECT password_hash FROM users WHERE id = ?1")?;
                Ok(stmt.query_row(params![user.id], |r| r.get(0))?)
            })?;
            if !verify_password(&req.password, &hash) {
                return Err(ApiError::unauthorized("password is incorrect"));
            }
            let now = Utc::now().timestamp();
            state.db.with_conn(|c| {
                let tx=c.unchecked_transaction()?;
                anyhow::ensure!(tx.execute("UPDATE users SET mfa_enabled=0,mfa_secret='',updated_at=?1 WHERE id=?2 AND mfa_secret=?3 AND password_hash=?4",params![now,user.id,active,hash])?==1,"MFA state changed");
                tx.execute("DELETE FROM sessions WHERE user_id=?1 AND token<>?2",params![user.id,digest])?;
                tx.commit()?;
                Ok(())
            })?;
            state.db.log_operation("auth", "mfa_disable", &user.username, &user.username, &client_ip(&headers), "success");
            ok_value(json!({ "enabled": false }))
        }
        _ => Err(ApiError::bad_request("unsupported mfa action")),
    }
}

fn build_totp(secret_base32: &str, username: &str) -> Result<TOTP, ApiError> {
    let bytes = Secret::Encoded(secret_base32.to_string())
        .to_bytes()
        .map_err(|_| ApiError::bad_request("invalid secret"))?;
    TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        30,
        bytes,
        Some("Armilore".to_string()),
        username.to_string(),
    )
    .map_err(|e| ApiError::internal(format!("totp init failed: {e}")))
}

fn verify_totp_code(secret_base32: &str, username: &str, code: &str) -> bool {
    let Ok(totp) = build_totp(secret_base32, username) else {
        return false;
    };
    totp.check_current(code).unwrap_or(false)
}

pub async fn get_panel_access(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_admin(&state, &headers)?;
    let cfg = state.config.read().map_err(|_| ApiError::internal("config lock"))?;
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
    pub listen: Option<String>,
    pub entrance: Option<String>,
    pub tls_enabled: Option<bool>,
    pub bind_domain_enabled: Option<bool>,
    pub bind_domain: Option<String>,
}

pub async fn update_panel_access(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpdatePanelAccessRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let mut restart_required = false;
    let updated = {
        let mut guard=state.config.write().map_err(|_|ApiError::internal("config lock"))?;
        let mut cfg=guard.clone();
        if let Some(listen) = req.listen {
            let trimmed = listen.trim();
            if !trimmed.is_empty() && trimmed != cfg.listen {
                let addr=trimmed.parse::<std::net::SocketAddr>().map_err(|_|ApiError::bad_request("invalid listen address"))?;
                if addr.port()==0||state.dev_mode&&!addr.ip().is_loopback(){return Err(ApiError::bad_request("invalid listen address"));}
                cfg.listen = trimmed.to_string();
                restart_required = true;
            }
        }
        if let Some(ent) = req.entrance {
            let clean = sanitize_entrance(&ent);
            if clean!=ent.trim().trim_matches('/')||!(6..=64).contains(&clean.len()){return Err(ApiError::bad_request("invalid entrance"));}
            if clean != cfg.entrance {
                cfg.entrance = clean;
            }
        }
        if let Some(tls) = req.tls_enabled {
            if tls != cfg.tls_enabled {
                cfg.tls_enabled = tls;
                restart_required = true;
            }
        }
        if let Some(b_en) = req.bind_domain_enabled {
            cfg.bind_domain_enabled = b_en;
        }
        if let Some(bd) = req.bind_domain {
            cfg.bind_domain = bd.trim().to_string();
        }
        if cfg.bind_domain_enabled && (cfg.bind_domain.is_empty()||cfg.bind_domain.len()>253||cfg.bind_domain.split('.').any(|s|s.is_empty()||s.len()>63||s.starts_with('-')||s.ends_with('-')||!s.bytes().all(|c|c.is_ascii_alphanumeric()||c==b'-'))){
           return Err(ApiError::bad_request("invalid domain"));
        }
        if !state.dev_mode{cfg.save(&state.layout.config_path())?;}
        *guard=cfg.clone();
        cfg
    };

    state.db.log_operation("panel", "access_update", &updated.entrance, &user.username, &client_ip(&headers), "success");
    ok_value(json!({
        "config": updated,
        "restart_required": restart_required
    }))
}

#[derive(Deserialize)]
pub struct PanelCertAction {
    pub action: String,
    #[serde(default)]
    pub hosts: Vec<String>,
    #[serde(default)]
    pub cert_pem: String,
    #[serde(default)]
    pub key_pem: String,
}

pub async fn manage_panel_cert(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PanelCertAction>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    match req.action.as_str() {
        "regenerate_self_signed" => {
            let snap = state.telemetry.snapshot();
            let mut hosts = snap.host.ips;
            hosts.extend(req.hosts);
            let cert = generate_self_signed_20y(&hosts)?;
            fs::create_dir_all(&state.layout.cert_dir).map_err(|e| ApiError::internal(e.to_string()))?;
            fs::write(state.layout.panel_cert_path(), &cert.cert_pem).map_err(|e| ApiError::internal(e.to_string()))?;
            fs::write(state.layout.panel_key_path(), &cert.key_pem).map_err(|e| ApiError::internal(e.to_string()))?;
            if let Ok(mut cfg) = state.config.write() {
                cfg.cert_mode = "self_signed".to_string();
                let _ = cfg.save(&state.layout.config_path());
            }
            state.db.log_operation("panel", "cert_regenerate", "self_signed_20y", &user.username, &client_ip(&headers), "success");
            ok_value(json!({
                "fingerprint": cert.fingerprint,
                "not_after": cert.not_after,
                "sans": cert.sans,
                "restart_required": true
            }))
        }
        "upload" => {
            if !req.cert_pem.contains("BEGIN CERTIFICATE") || !req.key_pem.contains("PRIVATE KEY") {
                return Err(ApiError::bad_request("valid PEM certificate and private key are required"));
            }
            fs::create_dir_all(&state.layout.cert_dir).map_err(|e| ApiError::internal(e.to_string()))?;
            fs::write(state.layout.panel_cert_path(), req.cert_pem.trim()).map_err(|e| ApiError::internal(e.to_string()))?;
            fs::write(state.layout.panel_key_path(), req.key_pem.trim()).map_err(|e| ApiError::internal(e.to_string()))?;
            if let Ok(mut cfg) = state.config.write() {
                cfg.cert_mode = "custom".to_string();
                let _ = cfg.save(&state.layout.config_path());
            }
            state.db.log_operation("panel", "cert_upload", "custom", &user.username, &client_ip(&headers), "success");
            ok_value(json!({ "uploaded": true, "restart_required": true }))
        }
        _ => Err(ApiError::bad_request("unsupported cert action")),
    }
}
