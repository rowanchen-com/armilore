//! An administrator can grant a signed-in member a time-limited download of one
//! reviewed file revision. Secrets travel in request bodies, never in the request URI.
use super::{blocking, files};
use crate::{
    auth::sha256_hex,
    http::{
        download::Download,
        error::{ApiError, ApiResult},
        extract::{AdminSession, AuthUser, client_ip},
    },
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Form, Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, Method},
    routing::{delete, get, post},
};
use hmac::digest::CtOutput;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/files/shares", get(list).post(create))
        .route("/files/shares/{id}", delete(revoke))
        .route("/files/shares/download", post(download))
        .layer(DefaultBodyLimit::max(8192))
}

fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

async fn list(State(state): State<AppState>, _: AdminSession) -> ApiResult {
    blocking(move || {
        state.db.with_conn(|db| {
            db.execute("DELETE FROM file_shares WHERE expires<=?1", [now()])?;
            let mut statement = db.prepare(
                "SELECT id, path, expires, code_hash<>'', failures
                 FROM file_shares ORDER BY id DESC",
            )?;
            let rows = statement
                .query_map([], |r| {
                    let locked = r.get::<_, u32>(4)? >= 5;
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "path": r.get::<_, String>(1)?,
                        "expires": r.get::<_, i64>(2)?,
                        "protected": r.get::<_, bool>(3)?,
                        "locked": locked
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(json!(rows))
        })
    })
    .await
}

#[derive(Deserialize)]
struct Grant {
    path: String,
    revision: String,
    minutes: i64,
    code: String,
}

async fn create(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Grant>,
) -> ApiResult {
    blocking(move || {
        let valid_code = req.code.is_empty()
            || ((6..=64).contains(&req.code.len())
                && req.code.bytes().all(|c| c.is_ascii_alphanumeric()));
        ensure!(
            (1..=10080).contains(&req.minutes) && valid_code,
            "invalid expiry or code"
        );
        let (path, _, _) = files::resolve_download(&state, &req.path)?;
        ensure!(
            path == std::path::Path::new(&req.path)
                && crate::ops::file_revision(&files::open_shared(&path)?.metadata()?)?
                    == req.revision,
            files::RevisionConflict
        );
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let code_hash = if req.code.is_empty() {
            String::new()
        } else {
            sha256_hex(format!("{token}:{}", req.code))
        };
        let expires = now() + req.minutes * 60;
        let id = state.db.with_conn(|db| {
            db.execute("DELETE FROM file_shares WHERE expires<=?1", [now()])?;
            let count = db.query_row("SELECT COUNT(*) FROM file_shares", [], |row| {
                row.get::<_, i64>(0)
            })?;
            ensure!(count < 200, "share limit reached");
            db.execute(
                "INSERT INTO file_shares(owner,token_hash,code_hash,path,revision,expires)
                 VALUES(?1,?2,?3,?4,?5,?6)",
                params![
                    user.id,
                    sha256_hex(&token),
                    code_hash,
                    req.path,
                    req.revision,
                    expires
                ],
            )?;
            Ok(db.last_insert_rowid())
        })?;
        state.db.try_log_operation(
            "files",
            "share.create",
            &format!("#{id} {}", req.path),
            &user.username,
            &client_ip(&headers),
            "success",
        )?;
        Ok(json!({"token":token,"expires":expires,"id":id}))
    })
    .await
}

async fn revoke(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Path((_, id)): Path<(String, i64)>,
) -> ApiResult {
    blocking(move || {
        state.db.with_conn(|db| {
            db.execute("DELETE FROM file_shares WHERE id=?1", [id])?;
            Ok(())
        })?;
        state.db.try_log_operation(
            "files",
            "share.revoke",
            &id.to_string(),
            &user.username,
            &client_ip(&headers),
            "success",
        )?;
        Ok(json!({"ok":true}))
    })
    .await
}

#[derive(Deserialize)]
struct Claim {
    token: String,
    #[serde(default)]
    code: String,
}

impl Claim {
    fn access(&self, state: &AppState) -> Result<(i64, String, String)> {
        ensure!(
            self.token.len() == 64 && self.code.len() <= 64,
            "invalid share"
        );
        state.db.with_conn(|db| {
            let (id, hash, path, revision) = db
                .query_row(
                    "SELECT s.id,s.code_hash,s.path,s.revision FROM file_shares s
                 JOIN users u ON u.id=s.owner WHERE u.enabled=1 AND u.role='admin'
                 AND s.token_hash=?1 AND s.expires>?2 AND s.failures<5",
                    params![sha256_hex(&self.token), now()],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?
                .context("invalid share")?;
            if !hash.is_empty() {
                let mut expected = [0u8; 32];
                hex::decode_to_slice(hash, &mut expected)?;
                let entered = Sha256::digest(format!("{}:{}", self.token, self.code));
                if CtOutput::<Sha256>::new(expected.into()) != CtOutput::new(entered) {
                    db.execute(
                        "UPDATE file_shares SET failures=failures+1 WHERE id=?1",
                        [id],
                    )?;
                    anyhow::bail!("invalid share");
                }
                db.execute("UPDATE file_shares SET failures=0 WHERE id=?1", [id])?;
            }
            Ok((id, path, revision))
        })
    }
}

async fn download(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Form(claim): Form<Claim>,
) -> ApiResult {
    if user.id == 0 {
        return Err(ApiError::forbidden("session required"));
    }
    let copy = state.clone();
    let opened = tokio::task::spawn_blocking(move || -> Result<_> {
        let (id, path, revision) = claim.access(&copy)?;
        let (resolved, name, _) = files::resolve_download(&copy, &path)?;
        ensure!(resolved == std::path::Path::new(&path), "invalid share");
        let file = files::open_shared(&resolved)?;
        ensure!(
            crate::ops::file_revision(&file.metadata()?)? == revision,
            "invalid share"
        );
        Ok((id, file, name, revision))
    })
    .await
    .map_err(|_| ApiError::internal("download unavailable"))?;
    let Ok((id, file, name, revision)) = opened else {
        state.db.log_operation(
            "files",
            "share.download",
            "-",
            &user.username,
            &client_ip(&headers),
            "failed",
        );
        use axum::response::IntoResponse;
        let mut response = axum::response::Redirect::to("/files/share?invalid=1").into_response();
        response.headers_mut().insert(
            "cache-control",
            axum::http::HeaderValue::from_static("no-store"),
        );
        return Ok(response);
    };
    state.db.try_log_operation(
        "files",
        "share.download",
        &id.to_string(),
        &user.username,
        &client_ip(&headers),
        "success",
    )?;
    Download::new(
        &state.db,
        "files",
        &format!("share #{id}"),
        user.username,
        Method::POST,
        headers,
    )
    .send(
        tokio::fs::File::from_std(file),
        &name,
        "application/octet-stream",
        Some(&revision),
        None,
        None,
    )
    .await
}
