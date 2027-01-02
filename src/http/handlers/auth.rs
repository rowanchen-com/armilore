//! Sign-in and sign-out, the current session, password changes and TOTP two-factor setup.

use crate::auth::{
    SESSION_COOKIE, create_session, delete_session, entrance_cookie, extract_cookie, hash_password,
    sha256_hex, verify_password,
};
use crate::config::{BUILD_ID, VERSION, source_url};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use totp_rs::{Algorithm, Builder, Secret, Totp};

mod sessions;
pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, post};

    axum::Router::new()
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/session", get(session_info))
        .route("/auth/password", post(change_password))
        .route("/auth/sessions", get(sessions::list).post(sessions::revoke))
        .route("/auth/mfa", get(mfa_status).post(mfa_action))
}

#[derive(Deserialize)]
pub struct LoginRequest {
    username: String,
    password: String,
    #[serde(default)]
    code: String,
}

fn session_cookie(token: &str, tls: bool, max_age: i64) -> HeaderValue {
    let secure = if tls { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"
    ))
    .expect("fixed cookie attributes and hexadecimal session token")
}

/// Public. At most 10 attempts per client IP per minute; a successful login does not count.
pub async fn login(
    State(state): State<AppState>,
    Path(entrance): Path<String>,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> ApiResult {
    let username = req.username.trim();
    let client = client_ip(&headers);
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let now = Timestamp::now().as_second();
    if req.password.len() > crate::auth::LOGIN_PASSWORD_BYTES
        || username.len() > crate::auth::LOGIN_NAME_BYTES
        || req.code.len() > 128
    {
        return Err(ApiError::unauthorized("invalid credentials"));
    }
    let attempt = state.db.with_conn(|c| {
        c.execute("DELETE FROM login_failures WHERE at<=?1", [now - 60])?;
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM login_failures WHERE ip=?1",
            [&client],
            |r| r.get(0),
        )?;
        if n >= 10 {
            return Ok(None);
        }
        c.execute(
            "INSERT INTO login_failures(ip,at) VALUES(?1,?2)",
            params![client, now],
        )?;
        Ok(Some(c.last_insert_rowid()))
    })?;
    let Some(attempt) = attempt else {
        state
            .db
            .log_panel_login(username, &client, &ua, "failed", "rate_limited");
        return Err(ApiError {
            status: StatusCode::TOO_MANY_REQUESTS,
            message: "Too many attempts. Retry in one minute.".into(),
        });
    };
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

    let candidate = req.password;
    let expected = row.as_ref().map(|(_, _, hash, ..)| hash.clone());
    let verified = tokio::task::spawn_blocking(move || {
        if let Some(hash) = expected {
            return verify_password(&candidate, &hash);
        }
        // Keep unknown usernames on the same Argon2 work path as incorrect passwords.
        let _ = hash_password(&candidate);
        false
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    let Some((user_id, uname, hash, role, enabled, mfa_enabled, mfa_secret)) =
        row.filter(|_| verified)
    else {
        state
            .db
            .log_panel_login(username, &client, &ua, "failed", "invalid_credentials");
        return Err(ApiError::unauthorized("invalid username or password"));
    };

    if enabled == 0 {
        state
            .db
            .log_panel_login(&uname, &client, &ua, "failed", "account_disabled");
        return Err(ApiError::forbidden("account disabled"));
    }

    if mfa_enabled != 0 && mfa_secret.is_empty() {
        return Err(ApiError::forbidden("MFA configuration unavailable"));
    }
    let mut recovery = None;
    if mfa_enabled != 0 && !mfa_secret.is_empty() {
        let code = req.code.trim();
        if code.is_empty() {
            return ok_value(json!({ "mfa_required": true }));
        }
        if code.len() == 20 && code.bytes().all(|b| b.is_ascii_alphanumeric()) {
            recovery = Some(code);
        } else if !verify_totp_code(&mfa_secret, &uname, code) {
            state
                .db
                .log_panel_login(&uname, &client, &ua, "failed", "invalid_mfa");
            return Err(ApiError::unauthorized("invalid verification code"));
        }
    }

    // The entrance may have changed while the password was being verified.
    // Serialize issuance with rotation so an old request cannot reopen the gate.
    let (token, ttl) = {
        let cfg = state
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock"))?;
        if cfg.entrance != entrance {
            return Err(ApiError::not_found("404 Not Found"));
        }
        let ttl = i64::from(cfg.policy.session_minutes.clamp(5, 10080)) * 60;
        (
            create_session(
                &state.db,
                user_id,
                &client,
                &hash,
                &mfa_secret,
                attempt,
                crate::auth::SessionOptions { ttl, recovery },
            )?,
            ttl,
        )
    };
    let Some(token) = token else {
        state
            .db
            .log_panel_login(&uname, &client, &ua, "failed", "invalid_mfa");
        return Err(ApiError::unauthorized("invalid verification code"));
    };
    if recovery.is_some() {
        state
            .db
            .log_operation("auth", "mfa_recovery", &uname, &uname, &client, "success");
    }
    state
        .db
        .log_panel_login(&uname, &client, &ua, "success", "");
    state
        .db
        .log_operation("auth", "login", &uname, &uname, &client, "success");

    let tls = crate::http::middleware::secure(&state, &headers);
    let mut resp = ok_value(json!({
        "mfa_required": false,
        "user": {
            "id": user_id,
            "username": uname,
            "role": role,
            "mfa_enabled": mfa_enabled != 0
        }
    }))?;
    resp.headers_mut()
        .append(header::SET_COOKIE, session_cookie(&token, tls, ttl));
    resp.headers_mut()
        .append(header::SET_COOKIE, entrance_cookie(&entrance, tls));
    Ok(resp)
}

/// Public. Deletes the session behind the cookie, if any, and clears the cookie.
pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    if let Some(token) = extract_cookie(&headers, SESSION_COOKIE) {
        let _ = delete_session(&state.db, &token);
    }
    let mut resp = ok_value(json!({}))?;
    resp.headers_mut().append(
        header::SET_COOKIE,
        session_cookie("", crate::http::middleware::secure(&state, &headers), 0),
    );
    Ok(resp)
}

pub async fn session_info(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
) -> ApiResult {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock"))?;
    ok_value(json!({
        "user": user,
        "client_ip": client_ip(&headers),
        "version": VERSION,
        "build_id": BUILD_ID,
        "source_url": source_url(),
        "entrance": cfg.entrance,
        "tls_enabled": cfg.tls_enabled,
        "locale": cfg.locale
    }))
}

#[derive(Deserialize)]
pub struct PasswordRequest {
    current_password: String,
    new_password: String,
}

/// Session users only. Revokes every session, MCP key and pending MFA enrollment of the
/// account.
pub async fn change_password(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Json(req): Json<PasswordRequest>,
) -> ApiResult {
    if user.id == 0 {
        return Err(ApiError::forbidden("session required"));
    }
    crate::auth::validate_new_password(&req.new_password)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let current_hash: String = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT password_hash FROM users WHERE id = ?1")?;
        Ok(stmt.query_row(params![user.id], |r| r.get(0))?)
    })?;
    if !verify_password(&req.current_password, &current_hash) {
        return Err(ApiError::unauthorized("current password is incorrect"));
    }
    let new_hash = hash_password(&req.new_password)?;
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let updated = tx.execute(
            "UPDATE users SET password_hash=?1,updated_at=?2 WHERE id=?3 AND password_hash=?4",
            params![new_hash, now, user.id, current_hash],
        )?;
        anyhow::ensure!(updated == 1, "Account changed");
        crate::auth::revoke_credentials(&tx, user.id)?;
        tx.commit()?;
        Ok(())
    })?;
    crate::auth::bootstrap::forget(&state.layout, &user.username);
    state.db.log_operation(
        "auth",
        "password",
        &user.username,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "updated": true }))
}

pub async fn mfa_status(AuthUser(user): AuthUser) -> ApiResult {
    ok_value(json!({
        "enabled": user.mfa_enabled
    }))
}

#[derive(Deserialize)]
pub struct MfaActionRequest {
    action: String,
    #[serde(default)]
    secret: String,
    #[serde(default)]
    code: String,
    #[serde(default)]
    password: String,
}

/// Session users only. `setup` checks the password and keeps a pending secret, bound to this
/// session, for five minutes; `enable` confirms it with a code; `disable` needs a code and
/// the password. Enabling and disabling sign out the account's other sessions.
pub async fn mfa_action(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Json(req): Json<MfaActionRequest>,
) -> ApiResult {
    let session = extract_cookie(&headers, SESSION_COOKIE)
        .ok_or_else(|| ApiError::forbidden("session required"))?;
    let digest = sha256_hex(&session);
    if user.id == 0 {
        return Err(ApiError::forbidden("session required"));
    }
    let now = Timestamp::now().as_second();
    match req.action.as_str() {
        "setup" if !user.mfa_enabled => {
            let hash: String = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT password_hash FROM users WHERE id=?1",
                    [user.id],
                    |r| r.get(0),
                )?)
            })?;
            if !verify_password(&req.password, &hash) {
                return Err(ApiError::forbidden("password is incorrect"));
            }
            let secret = Secret::generate();
            let encoded = secret.to_base32();
            let totp = build_totp(&encoded, &user.username)?;
            let qr = totp.to_qr_base64().unwrap_or_default();
            state.db.with_conn(|c| {
                c.execute(
                    "INSERT OR REPLACE INTO pending_mfa(user_id,session_hash,secret,expires_at) VALUES(?1,?2,?3,?4)",
                    params![user.id, digest, encoded, now + 300],
                )?;
                Ok(())
            })?;
            ok_value(json!({
                "secret": encoded,
                "otpauth_url": totp.to_url().unwrap_or_default(),
                "qr_data_url": if qr.is_empty() { String::new() } else { format!("data:image/png;base64,{qr}") }
            }))
        }
        "enable" if !user.mfa_enabled => {
            let pending: bool = state.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pending_mfa WHERE user_id=?1 AND session_hash=?2 AND secret=?3 AND expires_at>?4)",
                    params![user.id, digest, req.secret, now],
                    |row| row.get(0),
                )?)
            })?;
            if !pending {
                return Err(ApiError::bad_request("MFA enrollment expired"));
            }
            if req.secret.trim().is_empty() || req.code.trim().is_empty() {
                return Err(ApiError::bad_request(
                    "secret and verification code required",
                ));
            }
            if !verify_totp_code(req.secret.trim(), &user.username, req.code.trim()) {
                return Err(ApiError::bad_request("invalid verification code"));
            }
            let now = Timestamp::now().as_second();
            let codes = (0..8)
                .map(|_| crate::config::random_alnum(20))
                .collect::<Vec<_>>();
            let hashes = serde_json::to_string(&codes.iter().map(sha256_hex).collect::<Vec<_>>())?;
            state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                anyhow::ensure!(
                    tx.execute(
                        "DELETE FROM pending_mfa WHERE user_id=?1 AND session_hash=?2 AND secret=?3 AND expires_at>?4",
                        params![user.id, digest, req.secret, now],
                    )? == 1,
                    "MFA enrollment expired"
                );
                anyhow::ensure!(
                    tx.execute(
                        "UPDATE users SET mfa_enabled=1,mfa_secret=?1,mfa_recovery=?4,updated_at=?2 WHERE id=?3 AND mfa_enabled=0",
                        params![req.secret, now, user.id,hashes],
                    )? == 1,
                    "MFA state changed"
                );
                tx.execute(
                    "DELETE FROM sessions WHERE user_id=?1 AND token<>?2",
                    params![user.id, digest],
                )?;
                tx.commit()?;
                Ok(())
            })?;
            state.db.log_operation(
                "auth",
                "mfa_enable",
                &user.username,
                &user.username,
                &client_ip(&headers),
                "success",
            );
            ok_value(json!({ "enabled": true,"recovery_codes":codes }))
        }
        "disable" if user.mfa_enabled => {
            let active: String = state.db.with_conn(|c| {
                Ok(
                    c.query_row("SELECT mfa_secret FROM users WHERE id=?1", [user.id], |r| {
                        r.get(0)
                    })?,
                )
            })?;
            let recovery = req.code.trim().len() == 20;
            if !recovery && !verify_totp_code(&active, &user.username, req.code.trim()) {
                return Err(ApiError::bad_request("invalid verification code"));
            }
            let hash: String = state.db.with_conn(|c| {
                let mut stmt = c.prepare("SELECT password_hash FROM users WHERE id = ?1")?;
                Ok(stmt.query_row(params![user.id], |r| r.get(0))?)
            })?;
            if !verify_password(&req.password, &hash) {
                return Err(ApiError::unauthorized("password is incorrect"));
            }
            let now = Timestamp::now().as_second();
            state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                if recovery{
                    anyhow::ensure!(crate::auth::take_recovery(&tx,user.id,req.code.trim())?,"invalid verification code");
                }
                anyhow::ensure!(
                    tx.execute(
                        "UPDATE users SET mfa_enabled=0,mfa_secret='',mfa_recovery='',updated_at=?1 WHERE id=?2 AND mfa_secret=?3 AND password_hash=?4",
                        params![now, user.id, active, hash],
                    )? == 1,
                    "MFA state changed"
                );
                tx.execute(
                    "DELETE FROM sessions WHERE user_id=?1 AND token<>?2",
                    params![user.id, digest],
                )?;
                tx.commit()?;
                Ok(())
            })?;
            state.db.log_operation(
                "auth",
                "mfa_disable",
                &user.username,
                &user.username,
                &client_ip(&headers),
                "success",
            );
            ok_value(json!({ "enabled": false }))
        }
        _ => Err(ApiError::bad_request("unsupported mfa action")),
    }
}

fn build_totp(secret_base32: &str, username: &str) -> Result<Totp, ApiError> {
    let secret = Secret::try_from_base32(secret_base32)
        .map_err(|_| ApiError::bad_request("invalid secret"))?;
    Builder::new()
        .with_algorithm(Algorithm::SHA1)
        .with_digits(6)
        .with_skew(1)
        .with_step_duration(30)
        .with_secret(secret)
        .with_issuer(Some("Armilore"))
        .with_account_name(username)
        .build()
        .map_err(|e| ApiError::internal(format!("totp init failed: {e}")))
}

fn verify_totp_code(secret_base32: &str, username: &str, code: &str) -> bool {
    let Ok(totp) = build_totp(secret_base32, username) else {
        return false;
    };
    totp.check_current(code).is_some()
}
