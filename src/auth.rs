//! Accounts and credentials: password hashing, sessions, API tokens, cookie parsing and
//! request authentication.

use crate::db::Database;
use anyhow::{Result, anyhow};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::http::{HeaderMap, HeaderValue, header};
use hmac::digest::CtOutput;
use jiff::Timestamp;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(crate) mod bootstrap;
pub(crate) mod tokens;

pub const SESSION_COOKIE: &str = "armilore_session";
pub(crate) const ENTRANCE_COOKIE: &str = "armilore_entrance";
// The login endpoint must accept every credential that member management can create.
pub(crate) const LOGIN_NAME_BYTES: usize = 100;
pub(crate) const LOGIN_PASSWORD_BYTES: usize = 1024;

pub(crate) fn validate_username(username: &str) -> Result<()> {
    anyhow::ensure!(
        username.len() <= LOGIN_NAME_BYTES
            && username.chars().count() >= 3
            && !username.chars().any(char::is_control)
            && username == username.trim(),
        "username must be at least 3 characters and at most {LOGIN_NAME_BYTES} bytes without control characters or surrounding spaces"
    );
    Ok(())
}

pub(crate) fn validate_new_password(password: &str) -> Result<()> {
    anyhow::ensure!(
        password.len() <= 256 && password.chars().count() >= 12 && !password.trim().is_empty(),
        "password must be at least 12 characters and at most 256 bytes"
    );
    Ok(())
}

const SESSION_TTL_SECS: i64 = 60 * 60 * 24 * 7;

/// The authenticated caller: a session user, or an API token (`id` 0, `token:<name>`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Principal {
    pub id: i64,
    pub username: String,
    pub role: String,
    pub mfa_enabled: bool,
}

impl Principal {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

pub fn hash_password(password: &str) -> Result<String> {
    let hash = Argon2::default()
        .hash_password(password.as_bytes())
        .map_err(|e| anyhow!("argon2 hash failed: {e}"))?;
    Ok(hash.to_string())
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

/// Lower-case hex SHA-256: stored form of session and API tokens, file revisions and
/// certificate fingerprints.
pub fn sha256_hex(data: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(data))
}

/// Creates the first administrator unless one already exists.
pub fn ensure_admin_user(db: &Database, username: &str, password: &str) -> Result<bool> {
    validate_username(username)?;
    validate_new_password(password)?;
    let now = Timestamp::now().as_second();
    let hash = hash_password(password)?;
    db.with_conn(|c| {
        let changed = c.execute(
            "INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at)
             SELECT ?1, ?2, 'admin', 1, ?3, ?3
             WHERE NOT EXISTS(SELECT 1 FROM users WHERE role='admin')",
            params![username, hash, now],
        )?;
        Ok(changed == 1)
    })
}

/// Apply to the same transaction that changes the account. This also invalidates
/// setup codes obtained in the session just before the password was reset.
pub(crate) fn revoke_sign_in(tx: &rusqlite::Transaction<'_>, user_id: i64) -> Result<()> {
    tx.execute("DELETE FROM sessions WHERE user_id=?1", [user_id])?;
    tx.execute("DELETE FROM pending_mfa WHERE user_id=?1", [user_id])?;
    tx.execute("DELETE FROM api_tokens WHERE member_id=?1", [user_id])?;
    Ok(())
}

pub(crate) fn revoke_credentials(tx: &rusqlite::Transaction<'_>, user_id: i64) -> Result<()> {
    revoke_sign_in(tx, user_id)?;
    tx.execute("DELETE FROM mcp_keys WHERE member_id=?1", [user_id])?;
    Ok(())
}

pub(crate) fn take_recovery(
    c: &rusqlite::Transaction<'_>,
    user_id: i64,
    code: &str,
) -> Result<bool> {
    let saved: String = c.query_row(
        "SELECT mfa_recovery FROM users WHERE id=?1 AND mfa_enabled=1",
        [user_id],
        |r| r.get(0),
    )?;
    let mut hashes = serde_json::from_str::<Vec<String>>(&saved).unwrap_or_default();
    let n = hashes.len();
    let digest = CtOutput::<Sha256>::new(Sha256::digest(code.as_bytes()));
    hashes.retain(|stored| {
        let mut bytes = [0u8; 32];
        hex::decode_to_slice(stored, &mut bytes).is_err()
            || CtOutput::<Sha256>::new(bytes.into()) != digest
    });
    if hashes.len() == n {
        return Ok(false);
    }
    c.execute(
        "UPDATE users SET mfa_recovery=?1 WHERE id=?2",
        params![serde_json::to_string(&hashes)?, user_id],
    )?;
    Ok(true)
}

pub(crate) struct SessionOptions<'a> {
    pub ttl: i64,
    pub recovery: Option<&'a str>,
}

/// Issues a session token and stores its hash.
///
/// Fails if the account was disabled, or its password hash or MFA secret changed since the
/// caller checked them. On success it also deletes the caller's own `login_failures` row
/// (`attempt`), so a successful login does not count toward the rate limit.
pub(crate) fn create_session(
    db: &Database,
    user_id: i64,
    client_ip: &str,
    password_hash: &str,
    mfa_secret: &str,
    attempt: i64,
    options: SessionOptions<'_>,
) -> Result<Option<String>> {
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let now = Timestamp::now().as_second();
    let exp = now + options.ttl;
    db.with_conn(|conn| {
        let c = conn.unchecked_transaction()?;
        let active: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM users
             WHERE id=?1 AND password_hash=?2 AND mfa_secret=?3 AND enabled=1)",
            params![user_id, password_hash, mfa_secret],
            |r| r.get(0),
        )?;
        anyhow::ensure!(active, "account changed during login");
        if let Some(code) = options.recovery
            && !take_recovery(&c, user_id, code)?
        {
            return Ok(None);
        }
        c.execute(
            "DELETE FROM login_failures WHERE rowid=?1 AND ip=?2",
            params![attempt, client_ip],
        )?;
        c.execute("DELETE FROM sessions WHERE expires_at < ?1", params![now])?;
        c.execute(
            "INSERT INTO sessions (token, user_id, expires_at, client_ip, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![sha256_hex(&token), user_id, exp, client_ip, now],
        )?;
        c.commit()?;
        Ok(Some(token))
    })
}

pub fn delete_session(db: &Database, token: &str) -> Result<()> {
    db.with_conn(|c| {
        c.execute(
            "DELETE FROM sessions WHERE token = ?1",
            params![sha256_hex(token)],
        )?;
        Ok(())
    })
}

fn lookup_session(db: &Database, token: &str) -> Result<Option<Principal>> {
    let now = Timestamp::now().as_second();
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT u.id, u.username, u.role, u.mfa_enabled
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token = ?1 AND s.expires_at > ?2 AND u.enabled = 1",
        )?;
        let mut rows = stmt.query(params![sha256_hex(token), now])?;
        if let Some(r) = rows.next()? {
            Ok(Some(Principal {
                id: r.get(0)?,
                username: r.get(1)?,
                role: r.get(2)?,
                mfa_enabled: r.get::<_, i64>(3)? != 0,
            }))
        } else {
            Ok(None)
        }
    })
}

pub fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|raw| raw.split(';'))
        .find_map(|part| {
            let (k, v) = part.trim().split_once('=')?;
            (k.trim() == name).then(|| v.trim().to_string())
        })
}

/// This cookie permits reaching the login page. It never authenticates a user.
pub(crate) fn entrance_cookie(entrance: &str, tls: bool) -> HeaderValue {
    let secure = if tls { "; Secure" } else { "" };
    let digest = sha256_hex(entrance);
    HeaderValue::from_str(&format!(
        "{ENTRANCE_COOKIE}={digest}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL_SECS}{secure}"
    ))
    .expect("fixed cookie attributes and hexadecimal digest")
}

pub(crate) fn has_entrance_cookie(headers: &HeaderMap, entrance: &str) -> bool {
    let Some(value) = extract_cookie(headers, ENTRANCE_COOKIE) else {
        return false;
    };
    let mut supplied = [0u8; 32];
    // Decode only client input. CtOutput compares the full digest in constant time.
    hex::decode_to_slice(value, &mut supplied).is_ok()
        && CtOutput::<Sha256>::new(supplied.into()) == CtOutput::new(Sha256::digest(entrance))
}

pub(crate) fn session_user(db: &Database, headers: &HeaderMap) -> Option<Principal> {
    let cookie = extract_cookie(headers, SESSION_COOKIE)?;
    lookup_session(db, &cookie).ok().flatten()
}

/// Resolves the caller from the session cookie, then from an `Authorization: Bearer` API
/// token. Token principals get the `admin` role for admin-scope tokens, `viewer` otherwise.
pub fn authenticate_request(db: &Database, headers: &HeaderMap) -> Option<Principal> {
    if let Some(user) = session_user(db, headers) {
        return Some(user);
    }
    let (scope, name) = tokens::lookup(db, headers, &["read", "admin"])
        .ok()
        .flatten()?;
    Some(Principal {
        id: 0,
        username: format!("token:{name}"),
        role: if scope == "admin" {
            "admin".into()
        } else {
            "viewer".into()
        },
        mfa_enabled: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entrance_cookie_is_host_scoped_and_bound_to_the_current_path() {
        let cookie = entrance_cookie("my-panel", true);
        let value = cookie.to_str().unwrap();
        let (pair, attributes) = value.split_once("; ").unwrap();
        assert_eq!(
            pair,
            format!("armilore_entrance={}", sha256_hex("my-panel"))
        );
        assert_eq!(
            attributes,
            "Path=/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure"
        );
        assert!(
            !entrance_cookie("my-panel", false)
                .to_str()
                .unwrap()
                .contains("Secure")
        );
        let mut headers = HeaderMap::new();
        headers.append(header::COOKIE, HeaderValue::from_static("other=1"));
        headers.append(header::COOKIE, HeaderValue::from_str(pair).unwrap());
        assert!(has_entrance_cookie(&headers, "my-panel"));
        assert!(!has_entrance_cookie(&headers, "new-panel"));
    }
}
