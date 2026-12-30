//! Enterprise panel member & RBAC management: list, create, update (role, active state,
//! admin password reset, emergency 2FA unlock) and delete — serialized via `ops::run_audited`.

use crate::auth::{LOGIN_PASSWORD_BYTES, hash_password, validate_username};
use crate::db::Database;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminSession, AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Result, ensure};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, put};

    axum::Router::new()
        .route("/members", get(list_members).post(create_member))
        .route("/members/{id}", put(update_member).delete(delete_member))
}

pub async fn list_members(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, username, role, enabled, mfa_enabled, created_at,
            (SELECT json_group_array(install_id) FROM app_grants WHERE member_id=users.id)
            FROM users ORDER BY id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "username": r.get::<_, String>(1)?,
                "role": r.get::<_, String>(2)?,
                "enabled": r.get::<_, i64>(3)? != 0,
                "mfa_enabled": r.get::<_, i64>(4)? != 0,
                "created_at": r.get::<_, i64>(5)?,
                "install_ids":serde_json::from_str::<Vec<i64>>(&r.get::<_,String>(6)?).unwrap_or_default()
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateMemberRequest {
    username: String,
    password: String,
    #[serde(default = "default_role")]
    role: String,
}

#[derive(Deserialize)]
pub struct UpdateMemberRequest {
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub reset_mfa: bool,
    #[serde(default)]
    pub install_ids: Option<Vec<i64>>,
}

fn default_role() -> String {
    "operator".into()
}

fn normalize_role(raw: &str) -> Result<&'static str> {
    match raw.trim() {
        "admin" => Ok("admin"),
        "operator" => Ok("operator"),
        "viewer" => Ok("viewer"),
        _ => anyhow::bail!("role must be admin, operator, or viewer"),
    }
}

fn member_password(password: &str) -> Result<()> {
    ensure!(
        password.len() <= LOGIN_PASSWORD_BYTES
            && password.chars().count() >= 8
            && !password.trim().is_empty(),
        "member password must be at least 8 characters and at most {LOGIN_PASSWORD_BYTES} bytes"
    );
    Ok(())
}

fn assign_apps(
    tx: &rusqlite::Transaction<'_>,
    member: i64,
    role: &str,
    ids: Option<&[i64]>,
) -> Result<()> {
    if role != "operator" {
        tx.execute("DELETE FROM app_grants WHERE member_id=?1", [member])?;
        return Ok(());
    }
    let Some(ids) = ids else { return Ok(()) };
    ensure!(ids.len() <= 2048, "too many assigned instances");
    let mut desired = std::collections::HashSet::with_capacity(ids.len());
    ensure!(
        ids.iter().all(|&id| id > 0 && desired.insert(id)),
        "invalid or repeated instance"
    );
    let selected = serde_json::to_string(ids)?;
    let missing: Option<i64> = tx.query_row(
        "SELECT value FROM json_each(?1) WHERE value NOT IN (SELECT id FROM app_installs) LIMIT 1",
        [&selected],
        |r| r.get(0),
    ).optional()?;
    if let Some(id) = missing {
        anyhow::bail!("instance {id} no longer exists");
    }
    // Preserve existing grants and the per-instance permissions attached to them.
    tx.execute(
        "INSERT OR IGNORE INTO app_grants(member_id,install_id) SELECT ?1,value FROM json_each(?2)",
        params![member, selected],
    )?;
    tx.execute(
        "DELETE FROM app_grants WHERE member_id=?1 AND install_id NOT IN (SELECT value FROM json_each(?2))",
        params![member, selected],
    )?;
    Ok(())
}

/// Core transactional member update enforcing last-admin safety and immediate session revocation.
fn apply_member_update(
    db: &Database,
    actor_id: i64,
    target_id: i64,
    req: &UpdateMemberRequest,
) -> Result<String> {
    let next_hash = if let Some(ref pwd) = req.password {
        if !pwd.is_empty() {
            member_password(pwd)?;
            Some(hash_password(pwd)?)
        } else {
            None
        }
    } else {
        None
    };

    let now = Timestamp::now().as_second();
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let row: Option<(String, String, bool)> = tx
            .query_row(
                "SELECT username, role, enabled FROM users WHERE id = ?1",
                [target_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
            )
            .optional()?;
        let Some((username, current_role, current_enabled)) = row else {
            anyhow::bail!("member not found");
        };

        let next_role = match req.role.as_deref() {
            Some(r) => normalize_role(r)?,
            None => current_role.as_str(),
        };
        let next_enabled = req.enabled.unwrap_or(current_enabled);

        if actor_id == target_id && (next_role != "admin" || !next_enabled) {
            anyhow::bail!("cannot demote or disable your own administrator account");
        }

        if current_role == "admin" && (next_role != "admin" || !next_enabled) {
            let other_active_admins: i64 = tx.query_row(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND enabled = 1 AND id <> ?1",
                [target_id],
                |r| r.get(0),
            )?;
            ensure!(
                other_active_admins >= 1,
                "cannot demote or disable the last active administrator"
            );
        }

        tx.execute(
            "UPDATE users SET role = ?1, enabled = ?2, updated_at = ?3 WHERE id = ?4",
            params![next_role, if next_enabled { 1i64 } else { 0i64 }, now, target_id],
        )?;

        assign_apps(&tx, target_id, next_role, req.install_ids.as_deref())?;
        if let Some(ref hash) = next_hash {
            tx.execute(
                "UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3",
                params![hash, now, target_id],
            )?;
        }

        if req.reset_mfa {
            tx.execute(
                "UPDATE users SET mfa_enabled = 0, mfa_secret = '', mfa_recovery='', updated_at = ?1 WHERE id = ?2",
                params![now, target_id],
            )?;
        }

        // Revoke active sessions immediately when disabled, demoted, or password reset.
        if !next_enabled || next_hash.is_some() || next_role != current_role || req.reset_mfa {
            crate::auth::revoke_sign_in(&tx, target_id)?;
            tx.execute("UPDATE mcp_keys SET enabled=0 WHERE member_id=?1", [target_id])?;
        }

        tx.commit()?;
        Ok(username)
    })
}

pub async fn create_member(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<CreateMemberRequest>,
) -> ApiResult {
    let username = req.username.trim().to_string();
    validate_username(&username).map_err(|err| ApiError::bad_request(err.to_string()))?;
    member_password(&req.password).map_err(|err| ApiError::bad_request(err.to_string()))?;
    let role = normalize_role(&req.role).map_err(|err| ApiError::bad_request(err.to_string()))?;
    let hash = hash_password(&req.password)?;
    let now = Timestamp::now().as_second();
    let ip = client_ip(&headers);
    let id = crate::ops::run_audited(
        &state.db,
        "members",
        crate::ops::Audit {
            scope: "member",
            action: "create",
            target: &username,
            actor: &user.username,
            ip: &ip,
        },
        || async {
            state.db.with_conn(|c| {
                let added = c.execute(
                    "INSERT INTO users (username, password_hash, role, enabled, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 1, ?4, ?4)
                     ON CONFLICT(username) DO NOTHING",
                    params![username, hash, role, now],
                )?;
                ensure!(added == 1, "username already in use");
                Ok(c.last_insert_rowid())
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "id": id }))
}

/// Updates a member's RBAC role, active state, password, or resets 2FA.
pub async fn update_member(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<UpdateMemberRequest>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let target_label = format!("member#{id}");
    let updated_name = crate::ops::run_audited(
        &state.db,
        "members",
        crate::ops::Audit {
            scope: "member",
            action: "update",
            target: &target_label,
            actor: &user.username,
            ip: &ip,
        },
        || async { apply_member_update(&state.db, user.id, id, &req) },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    if req.password.as_ref().is_some_and(|pwd| !pwd.is_empty()) {
        crate::auth::bootstrap::forget(&state.layout, &updated_name);
    }
    ok_value(json!({ "id": id, "username": updated_name, "saved": true }))
}

/// Session administrators only, and never their own account. The member's MCP keys go too.
pub async fn delete_member(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
) -> ApiResult {
    if user.id == id {
        return Err(ApiError::bad_request("cannot delete your own account"));
    }
    let ip = client_ip(&headers);
    let target = id.to_string();
    let removed_name = crate::ops::run_audited(
        &state.db,
        "members",
        crate::ops::Audit {
            scope: "member",
            action: "delete",
            target: &target,
            actor: &user.username,
            ip: &ip,
        },
        || async {
            state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                let member: Option<(String, String)> = tx
                    .query_row("SELECT username, role FROM users WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional()?;
                let Some((username, role)) = member else {
                    anyhow::bail!("member not found");
                };
                if role == "admin" {
                    let others: i64 = tx.query_row(
                        "SELECT COUNT(*) FROM users WHERE role = 'admin' AND enabled = 1 AND id <> ?1",
                        [id],
                        |r| r.get(0),
                    )?;
                    ensure!(others >= 1, "cannot delete the last active administrator");
                }
                crate::auth::revoke_credentials(&tx, id)?;
                tx.execute("DELETE FROM users WHERE id = ?1", params![id])?;
                tx.commit()?;
                Ok(username)
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    crate::auth::bootstrap::forget(&state.layout, &removed_name);
    ok_value(json!({ "deleted": id }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn member_update_enforces_last_admin_and_revokes_sessions() {
        let dir = TempTestDir::new("members");
        let db = Database::open(&dir.0.join("test.sqlite")).unwrap();
        let now = Timestamp::now().as_second();
        let hash = hash_password("initial-secret-123").unwrap();

        let (admin_id, ops_id) = db
            .with_conn(|c| {
                c.execute(
                    "INSERT INTO users (username, password_hash, role, enabled, mfa_enabled, mfa_secret, created_at, updated_at)
                     VALUES ('boss', ?1, 'admin', 1, 0, '', ?2, ?2)",
                    params![hash, now],
                )?;
                let a = c.last_insert_rowid();
                c.execute(
                    "INSERT INTO users (username, password_hash, role, enabled, mfa_enabled, mfa_secret, created_at, updated_at)
                     VALUES ('alice', ?1, 'operator', 1, 1, 'SECRET', ?2, ?2)",
                    params![hash, now],
                )?;
                let b = c.last_insert_rowid();
                c.execute(
                    "INSERT INTO sessions (token, user_id, expires_at, client_ip, created_at)
                     VALUES ('tok-alice', ?1, ?2, '127.0.0.1', ?3)",
                    params![b, now + 3600, now],
                )?;
                Ok((a, b))
            })
            .unwrap();

        // Cannot disable/demote last active admin (even from API token actor_id=0)
        assert!(
            apply_member_update(
                &db,
                0,
                admin_id,
                &UpdateMemberRequest {
                    role: Some("viewer".into()),
                    enabled: None,
                    password: None,
                    reset_mfa: false,
                    install_ids: None,
                }
            )
            .is_err()
        );

        // Disable alice + reset her MFA + demote to viewer -> revokes session & clears MFA!
        let updated = apply_member_update(
            &db,
            admin_id,
            ops_id,
            &UpdateMemberRequest {
                role: Some("viewer".into()),
                enabled: Some(false),
                password: None,
                reset_mfa: true,
                install_ids: None,
            },
        )
        .unwrap();
        assert_eq!(updated, "alice");

        let (role, enabled, mfa_enabled, sess_count): (String, i64, i64, i64) = db
            .with_conn(|c| {
                let (r, e, m): (String, i64, i64) = c.query_row(
                    "SELECT role, enabled, mfa_enabled FROM users WHERE id = ?1",
                    [ops_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?;
                let sc: i64 = c.query_row(
                    "SELECT COUNT(*) FROM sessions WHERE user_id = ?1",
                    [ops_id],
                    |row| row.get(0),
                )?;
                Ok((r, e, m, sc))
            })
            .unwrap();
        assert_eq!(role, "viewer");
        assert_eq!(enabled, 0);
        assert_eq!(mfa_enabled, 0);
        assert_eq!(sess_count, 0);
    }
}
