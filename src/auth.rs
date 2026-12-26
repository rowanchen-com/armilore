//! Accounts and credentials: password hashing, sessions, API tokens, cookie parsing and
//! request authentication.

use crate::db::Database;
use anyhow::{Result, anyhow};
use argon2::password_hash::SaltString;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::http::{HeaderMap, header};
use chrono::Utc;
use rand::rngs::OsRng;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const SESSION_COOKIE: &str = "armilore_session";
const SESSION_TTL_SECS: i64 = 60 * 60 * 24 * 7;

/// The authenticated caller: a session user, or an API token (`id` 0, `token:<name>`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Principal {
    pub id: i64,
    pub username: String,
    pub role: String,
    pub mfa_enabled: bool,
    pub sites: Vec<i64>,
    pub nodes: Vec<i64>,
}

impl Principal {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

pub fn hash_password(password: &str) -> Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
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
pub fn ensure_admin_user(db: &Database, username: &str, password: &str) -> Result<()> {
    let now = Utc::now().timestamp();
    let count: i64 = db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT COUNT(*) FROM users WHERE role = 'admin'")?;
        Ok(stmt.query_row([], |r| r.get(0))?)
    })?;
    if count > 0 {
        return Ok(());
    }
    let hash = hash_password(password)?;
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at)
             VALUES (?1, ?2, 'admin', 1, ?3, ?3)",
            params![username, hash, now],
        )?;
        Ok(())
    })
}

/// Issues a session token and stores its hash.
///
/// Fails if the account was disabled, or its password hash or MFA secret changed since the
/// caller checked them. On success it also deletes the caller's own `login_failures` row
/// (`attempt`), so a successful login does not count toward the rate limit.
pub fn create_session(
    db: &Database,
    user_id: i64,
    client_ip: &str,
    password_hash: &str,
    mfa_secret: &str,
    attempt: i64,
) -> Result<String> {
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let now = Utc::now().timestamp();
    let exp = now + SESSION_TTL_SECS;
    db.with_conn(|c| {
        let active: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id=?1 AND password_hash=?2 AND mfa_secret=?3 AND enabled=1)",
            params![user_id, password_hash, mfa_secret],
            |r| r.get(0),
        )?;
        anyhow::ensure!(active, "account changed during login");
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
        Ok(())
    })?;
    Ok(token)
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
    let now = Utc::now().timestamp();
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT u.id, u.username, u.role, u.mfa_enabled, u.sites_json, u.nodes_json
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token = ?1 AND s.expires_at > ?2 AND u.enabled = 1",
        )?;
        let mut rows = stmt.query(params![sha256_hex(token), now])?;
        if let Some(r) = rows.next()? {
            let sites_raw: String = r.get(4)?;
            let nodes_raw: String = r.get(5)?;
            Ok(Some(Principal {
                id: r.get(0)?,
                username: r.get(1)?,
                role: r.get(2)?,
                mfa_enabled: r.get::<_, i64>(3)? != 0,
                sites: serde_json::from_str(&sites_raw).unwrap_or_default(),
                nodes: serde_json::from_str(&nodes_raw).unwrap_or_default(),
            }))
        } else {
            Ok(None)
        }
    })
}

/// Looks up an API token and stamps `last_used_at`. Returns `(scope, name)`.
fn lookup_token(db: &Database, token: &str) -> Result<Option<(String, String)>> {
    let hash = sha256_hex(token);
    let now = Utc::now().timestamp();
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT t.id,t.scope,t.name FROM api_tokens t
            WHERE t.token_hash=?1 AND (t.member_id IS NULL OR EXISTS
                (SELECT 1 FROM users WHERE id=t.member_id AND enabled=1 AND role='admin'))",
        )?;
        let mut rows = stmt.query(params![hash])?;
        if let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            let scope: String = r.get(1)?;
            let _ = c.execute(
                "UPDATE api_tokens SET last_used_at = ?1 WHERE id = ?2",
                params![now, id],
            );
            Ok(Some((scope, r.get::<_, String>(2)?)))
        } else {
            Ok(None)
        }
    })
}

pub fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    raw.split(';').find_map(|part| {
        let (k, v) = part.trim().split_once('=')?;
        (k.trim() == name).then(|| v.trim().to_string())
    })
}

/// Resolves the caller from the session cookie, then from an `Authorization: Bearer` API
/// token. Token principals get the `admin` role for admin-scope tokens, `viewer` otherwise.
pub fn authenticate_request(db: &Database, headers: &HeaderMap) -> Option<Principal> {
    if let Some(user) = extract_cookie(headers, SESSION_COOKIE)
        .and_then(|cookie| lookup_session(db, &cookie).ok().flatten())
    {
        return Some(user);
    }
    let bearer = headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")?;
    let (scope, name) = lookup_token(db, bearer.trim()).ok().flatten()?;
    Some(Principal {
        id: 0,
        username: format!("token:{name}"),
        role: if scope == "admin" {
            "admin".into()
        } else {
            "viewer".into()
        },
        mfa_enabled: false,
        sites: vec![],
        nodes: vec![],
    })
}
