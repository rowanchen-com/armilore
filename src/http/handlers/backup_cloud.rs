//! Cloud backup storage targets (S3 / OSS / COS / WebDAV / SFTP) and full-object
//! backup ledger (`panel` / `website` / `database` / `app`).

use crate::backup_engine;
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use crate::storage;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Response;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

pub async fn list_targets(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, kind, endpoint, bucket, region, prefix, username, extra_json, created_at, updated_at
             FROM backup_targets ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let extra_raw: String = r.get(8)?;
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "kind": r.get::<_, String>(2)?,
                "endpoint": r.get::<_, String>(3)?,
                "bucket": r.get::<_, String>(4)?,
                "region": r.get::<_, String>(5)?,
                "prefix": r.get::<_, String>(6)?,
                "username": r.get::<_, String>(7)?,
                "extra": serde_json::from_str::<Value>(&extra_raw).unwrap_or_else(|_| json!({})),
                "created_at": r.get::<_, i64>(9)?,
                "updated_at": r.get::<_, i64>(10)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveStorageTargetRequest {
    #[serde(default)]
    id: Option<i64>,
    name: String,
    kind: String,
    #[serde(default)]
    endpoint: String,
    #[serde(default)]
    bucket: String,
    #[serde(default)]
    region: String,
    #[serde(default)]
    prefix: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    secret: Option<String>,
    #[serde(default)]
    extra: Value,
}

pub async fn save_target(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveStorageTargetRequest>,
) -> ApiResult {
    let name = req.name.trim();
    let kind = req.kind.trim().to_ascii_lowercase();
    if name.is_empty()
        || name.len() > 80
        || !matches!(
            kind.as_str(),
            "s3" | "oss" | "cos" | "r2" | "webdav" | "sftp"
        )
    {
        return Err(ApiError::bad_request(
            "valid target name and kind (s3, oss, cos, r2, webdav, sftp) required",
        ));
    }
    if req.endpoint.trim().is_empty()
        || req.endpoint.chars().any(char::is_control)
        || req.prefix.split('/').any(|v| matches!(v, "." | ".."))
        || req.prefix.contains(['?', '#', '\\'])
    {
        return Err(ApiError::bad_request("invalid storage endpoint or path"));
    }
    if kind == "sftp" {
        if !req.extra["port"].is_null()
            && !req.extra["port"]
                .as_u64()
                .is_some_and(|p| (1..=65535).contains(&p))
        {
            return Err(ApiError::bad_request("invalid SFTP port"));
        }
        let (host, port) = storage::sftp::parse_host_port(&req.endpoint, 22);
        if host.is_empty()
            || port == 0
            || req.username.trim().is_empty()
            || (host.contains(':') && host.parse::<std::net::Ipv6Addr>().is_err())
        {
            return Err(ApiError::bad_request("invalid SFTP host or user"));
        }
        if req
            .secret
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty() && !s.contains("PRIVATE KEY-----"))
        {
            return Err(ApiError::bad_request(
                "SFTP expects a private key, not a password",
            ));
        }
    } else if matches!(kind.as_str(), "s3" | "oss" | "cos" | "r2") {
        storage::s3::build_url_and_host(
            &req.endpoint,
            &req.bucket,
            "",
            matches!(kind.as_str(), "oss" | "cos"),
        )?;
    }
    let empty = json!({});
    let extra_json = serde_json::to_string(if req.extra.is_object() {
        &req.extra
    } else {
        &empty
    })?;
    let now = Timestamp::now().as_second();
    let ip = client_ip(&headers);

    let id = crate::ops::run_audited(
        &state.db,
        "backup",
        "backup",
        "save",
        &format!("storage:{name}"),
        &user.username,
        &ip,
        || async {
            state.db.with_conn(|c| {
                if let Some(id) = req.id {
                    let changed = c.execute(
                        "UPDATE backup_targets
                         SET name=?2, kind=?3, endpoint=?4, bucket=?5, region=?6, prefix=?7,
                             username=?8, secret=COALESCE(?9, secret), extra_json=?10, updated_at=?11
                         WHERE id=?1 AND ((kind=?3 AND endpoint=?4 AND username=?8 AND bucket=?5 AND prefix=?7)
                            OR (?9 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM backup_records WHERE storage_id=?1 AND remote_path<>'')))",
                        params![
                            id,
                            name,
                            kind,
                            req.endpoint.trim(),
                            req.bucket.trim(),
                            req.region.trim(),
                            req.prefix.trim(),
                            req.username.trim(),
                            req.secret.as_deref().filter(|s| !s.is_empty()),
                            extra_json,
                            now
                        ],
                    )?;
                    anyhow::ensure!(changed == 1, "unknown or linked target, or destination change requires fresh credentials");
                    Ok(id)
                } else {
                    c.execute(
                        "INSERT INTO backup_targets (name, kind, endpoint, bucket, region, prefix, username, secret, extra_json, created_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                        params![
                            name,
                            kind,
                            req.endpoint.trim(),
                            req.bucket.trim(),
                            req.region.trim(),
                            req.prefix.trim(),
                            req.username.trim(),
                            req.secret.as_deref().unwrap_or(""),
                            extra_json,
                            now
                        ],
                    )?;
                    Ok(c.last_insert_rowid())
                }
            })
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "id": id }))
}

pub async fn delete_target(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _lease = crate::ops::lock_resource("backup").await;
    let deleted=state.db.with_conn(|c|{
        let used:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM schedules WHERE storage_id=?1 UNION ALL SELECT 1 FROM backup_records WHERE storage_id=?1 AND remote_path<>'')",[id],|r|r.get(0))?;
        anyhow::ensure!(!used,"remove linked schedules and remote backups before removing this target");
        Ok(c.execute("DELETE FROM backup_targets WHERE id=?1",[id])?)
    })?;
    if deleted == 0 {
        return Err(ApiError::not_found("storage target not found"));
    }
    state.db.log_operation(
        "backup",
        "delete",
        &format!("storage#{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}

pub async fn retrieve_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        crate::ops::run_audited(
            &state.db,
            "backup",
            "backup",
            "retrieve",
            &format!("record#{id}"),
            &user.username,
            &client_ip(&headers),
            || async { backup_engine::recovery::retrieve(&state, id).await },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({"retrieved":id}))
    })
    .await
}

#[derive(Deserialize)]
pub struct RestoreRequest {
    sha256: String,
    target_name: String,
    #[serde(default)]
    database_name: String,
}

pub async fn restore_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RestoreRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let ip = client_ip(&headers);
        let data = crate::ops::run_audited(
            &state.db,
            "backup",
            "backup",
            "restore",
            &format!("record#{id}"),
            &user.username,
            &ip,
            || async {
                let matches=state.db.with_conn(|c|Ok(c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM backup_records WHERE id=?1 AND sha256=?2 AND target_name=?3 AND database_name=?4)",
                    params![id,req.sha256,req.target_name,req.database_name], |r| r.get::<_,bool>(0))?))?;
                anyhow::ensure!(matches,"backup selection changed; refresh before restoring");
                backup_engine::restore_backup(&state,id).await
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(data)
    })
    .await
}

pub async fn download_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let rec: Option<(String, String)> = state.db.with_conn(|c| {
        use rusqlite::OptionalExtension;
        c.query_row(
            "SELECT scope, filename FROM backup_records WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(Into::into)
    })?;
    let Some((scope, filename)) = rec else {
        return Err(ApiError::not_found("backup record not found"));
    };
    let path = backup_engine::resolve_record_file(&state, &scope, &filename)
        .map_err(|e| ApiError::not_found(e.to_string()))?;
    let (body, len) = crate::net_http::file_body(&path)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    state.db.log_operation(
        "backup",
        "download",
        &filename,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{filename}\""),
        )
        .header(header::CONTENT_LENGTH, len)
        .body(body)
        .map_err(|e| ApiError::internal(e.to_string()))
}

pub async fn test_target(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let target = backup_engine::load_storage_target(&state, id)?
        .ok_or_else(|| ApiError::not_found("storage target not found"))?;
    let res = storage::test_target(state.layout.cert_dir(), &target).await;
    state.db.log_operation(
        "backup",
        "verify",
        &format!("storage:{}", target.name),
        &user.username,
        &client_ip(&headers),
        if res.is_ok() { "success" } else { "failed" },
    );
    match res {
        Ok(()) => ok_value(json!({ "ok": true, "reachable": true })),
        Err(err) => ok_value(json!({ "ok": false, "reachable": false, "error": err.to_string() })),
    }
}

#[derive(Deserialize)]
pub struct RecordQuery {
    before: Option<i64>,
    limit: Option<u16>,
}
pub async fn list_records(
    State(state): State<AppState>,
    _: AdminUser,
    axum::extract::Query(query): axum::extract::Query<RecordQuery>,
) -> ApiResult {
    let limit = query.limit.unwrap_or(200).clamp(1, 200);
    let before = query.before.unwrap_or(i64::MAX);
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT r.id, r.scope, r.target_name, r.storage_id, COALESCE(t.name, 'Local'),
                    r.filename, r.remote_path, r.size, r.sha256, r.status, r.error, r.created_at,
                    r.restore_state,r.restore_error,r.restore_time, COALESCE(s.id,0),s.sha256,
                    EXISTS(SELECT 1 FROM backup_records x WHERE x.safety_id=r.id AND x.restore_state IN ('applying','failed','interrupted')),r.database_name
             FROM backup_records r
             LEFT JOIN backup_records s ON s.id=r.safety_id AND s.scope=r.scope AND s.target_name=r.target_name AND s.database_name=r.database_name
             LEFT JOIN backup_targets t ON t.id = r.storage_id
             WHERE r.id<?1 ORDER BY r.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![before,limit], |r| {
            let scope:String=r.get(1)?;
            let filename:String=r.get(5)?;
            let local=backup_engine::record_path(&state,&scope,&filename)
                .is_ok_and(|path|path.symlink_metadata().is_ok_and(|m|m.is_file()));
            Ok(json!({
                "local":local,
                "restore_state":r.get::<_,String>(12)?,
                "restore_error":r.get::<_,String>(13)?,
                "restore_time":r.get::<_,i64>(14)?,
                "safety_id":r.get::<_,i64>(15)?,
                "safety_sha256":r.get::<_,Option<String>>(16)?,
                "protected":r.get::<_,bool>(17)?,
                "database_name":r.get::<_,String>(18)?,
                "id": r.get::<_, i64>(0)?,
                "scope": r.get::<_, String>(1)?,
                "target_name": r.get::<_, String>(2)?,
                "storage_id": r.get::<_, i64>(3)?,
                "storage_name": r.get::<_, String>(4)?,
                "filename": r.get::<_, String>(5)?,
                "remote_path": r.get::<_, String>(6)?,
                "size": r.get::<_, i64>(7)?,
                "sha256": r.get::<_, String>(8)?,
                "status": r.get::<_, String>(9)?,
                "error": r.get::<_, String>(10)?,
                "created_at": r.get::<_, i64>(11)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateObjectBackupRequest {
    scope: String,
    #[serde(default)]
    target_name: String,
    #[serde(default)]
    database_name: String,
    #[serde(default)]
    storage_id: i64,
}

pub async fn create_record(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateObjectBackupRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let scope = req.scope.trim().to_ascii_lowercase();
        let target_name = if scope == "panel" {
            scope.clone()
        } else {
            req.target_name.trim().to_string()
        };
        let ip = client_ip(&headers);
        let rec = crate::ops::run_audited(
            &state.db,
            "backup",
            "backup",
            "create",
            &format!("{scope}:{target_name}"),
            &user.username,
            &ip,
            || async {
                backup_engine::run_selected_backup(
                    &state,
                    &scope,
                    &target_name,
                    req.storage_id,
                    req.database_name.trim(),
                )
                .await
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

        ok_value(rec)
    })
    .await
}

pub async fn delete_record(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let _lease = crate::ops::lock_resource("backup").await;
        let filename = backup_engine::retention::remove(&state, id, false)
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        state.db.log_operation(
            "backup",
            "delete",
            &filename,
            &user.username,
            &client_ip(&headers),
            "success",
        );
        ok_value(json!({ "deleted": id }))
    })
    .await
}
