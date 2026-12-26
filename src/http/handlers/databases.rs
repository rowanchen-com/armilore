//! Database inventory from local application packages and saved remote connection profiles.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

pub async fn list_db_profiles(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT name, engine, host, port, username, created_at FROM database_profiles ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(json!({
                "name": r.get::<_, String>(0)?,
                "engine": r.get::<_, String>(1)?,
                "host": r.get::<_, String>(2)?,
                "port": r.get::<_, i64>(3)?,
                "username": r.get::<_, String>(4)?,
                "created_at": r.get::<_, i64>(5)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveDbProfileRequest {
    name: String,
    engine: String,
    host: String,
    port: i64,
    username: String,
    password: Option<String>,
    #[serde(default)]
    edit: bool,
}

pub async fn save_db_profile(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveDbProfileRequest>,
) -> ApiResult {
    let name = req.name.trim();
    let host = req.host.trim();
    let username = req.username.trim();
    let engine = req.engine.trim();
    if name.is_empty()
        || name.len() > 128
        || matches!(name, "." | "..")
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
        || host.is_empty()
        || host.len() > 253
        || host
            .chars()
            .any(|c| !c.is_ascii_alphanumeric() && !matches!(c, '.' | ':' | '-' | '_'))
        || !(1..=65535).contains(&req.port)
        || !matches!(engine, "mysql" | "postgres" | "redis")
        || (username.is_empty() && engine != "redis")
        || username.len() > 128
        || username.chars().any(char::is_control)
    {
        return Err(ApiError::bad_request(
            "invalid connection name, engine, host, port or username",
        ));
    }
    let _backup = crate::ops::lock_resource("backup").await;
    let _sites = crate::sites::apply::lock().await;
    let changed=state.db.with_conn(|c|{
        if req.edit{
            let in_use:bool=c.query_row(
                "SELECT EXISTS(SELECT 1 FROM database_profiles p WHERE p.name=?1
                  AND (p.host<>?2 OR p.port<>?3 OR p.engine<>?4)
                  AND (EXISTS(SELECT 1 FROM websites WHERE json_extract(spec_json,'$.database.profile')=p.name)
                      OR EXISTS(SELECT 1 FROM schedules WHERE action='object_backup' AND backup_scope='database' AND target=p.name)))",
                params![name,host,req.port,engine],|r|r.get(0))?;
            anyhow::ensure!(!in_use,"unlink dependent websites and schedules before changing the database destination");
        }
        if req.edit {
            Ok(c.execute("UPDATE database_profiles SET engine=?2,host=?3,port=?4,username=?5,password=COALESCE(?6,password)
              WHERE name=?1 AND (?6 IS NOT NULL OR (engine=?2 AND host=?3 AND port=?4 AND username=?5))",
              params![name,engine,host,req.port,username,req.password])?)
        }else{
            Ok(c.execute("INSERT INTO database_profiles(name,engine,host,port,username,password,created_at)
              VALUES(?1,?2,?3,?4,?5,COALESCE(?6,''),?7) ON CONFLICT(name) DO NOTHING",
              params![name,engine,host,req.port,username,req.password,Timestamp::now().as_second()])?)
        }
    })?;
    if changed == 0 {
        return Err(ApiError::bad_request(if req.edit {
            "profile missing or changed destination requires a new password"
        } else {
            "connection name already exists"
        }));
    }
    state.db.log_operation(
        "database",
        "save_profile",
        req.name.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "saved": true }))
}

pub async fn delete_db_profile(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let _backup = crate::ops::lock_resource("backup").await;
    let _sites = crate::sites::apply::lock().await;
    let deleted=state.db.with_conn(|c|{
        let linked:Option<String>={
            use rusqlite::OptionalExtension;
            c.query_row("SELECT primary_domain FROM websites WHERE json_extract(spec_json,'$.database.profile')=?1
                UNION ALL SELECT name FROM schedules WHERE action='object_backup' AND backup_scope='database' AND target=?1 LIMIT 1",
                [&name],|r|r.get(0)).optional()?
        };
        if let Some(label)=linked{anyhow::bail!("connection is still in use by {label}");}
        Ok(c.execute("DELETE FROM database_profiles WHERE name=?1",[&name])?)
    }).map_err(|e|ApiError::bad_request(e.to_string()))?;
    if deleted == 0 {
        return Err(ApiError::not_found("connection not found"));
    }
    state.db.log_operation(
        "database",
        "delete_profile",
        &name,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": name }))
}

#[derive(Deserialize)]
pub struct TestDbProfileRequest {
    #[serde(default)]
    engine: String,
    host: String,
    port: i64,
}

/// Tests real TCP reachability (with 3s timeout) and measures latency for a remote DB endpoint.
pub async fn test_db_profile(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<TestDbProfileRequest>,
) -> ApiResult {
    let host = req.host.trim();
    let engine = req.engine.trim();
    if host.is_empty()
        || host.len() > 253
        || host
            .chars()
            .any(|c| !c.is_ascii_alphanumeric() && !matches!(c, '.' | ':' | '-' | '_'))
        || !(1..=65535).contains(&req.port)
    {
        return Err(ApiError::bad_request("invalid host or port"));
    }

    let port = req.port as u16;
    let target_addr = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };

    let started = Instant::now();
    let connect_res =
        tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(&target_addr)).await;
    let latency_ms = started.elapsed().as_millis() as i64;

    let (reachable, error) = match connect_res {
        Ok(Ok(_stream)) => (true, String::new()),
        Ok(Err(err)) => (false, err.to_string()),
        Err(_) => (false, "connection timed out (3s)".to_string()),
    };

    state.db.log_operation(
        "database",
        "test_profile",
        &format!("{engine}@{host}:{port}"),
        &user.username,
        &client_ip(&headers),
        if reachable { "success" } else { "failed" },
    );

    ok_value(json!({
        "reachable": reachable,
        "latency_ms": latency_ms,
        "engine": engine,
        "address": format!("{host}:{port}"),
        "error": error
    }))
}

async fn inventory_rows(
    dir: &std::path::Path,
    script: &std::path::Path,
    root: &std::path::Path,
    action: &str,
    columns: usize,
) -> anyhow::Result<Vec<Vec<String>>> {
    use anyhow::{Context, ensure};
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut process = tokio::process::Command::new("bash")
        .arg(script)
        .arg(action)
        .current_dir(dir)
        .env("ARMILORE_ROOT", root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut stdout = process
        .stdout
        .take()
        .context("inventory stdout missing")?
        .take(2 * 1024 * 1024 + 1);
    let mut stderr = process
        .stderr
        .take()
        .context("inventory stderr missing")?
        .take(8193);
    let mut data = Vec::new();
    let mut diagnostics = Vec::new();
    tokio::time::timeout(std::time::Duration::from_secs(15), async {
        tokio::try_join!(
            stdout.read_to_end(&mut data),
            stderr.read_to_end(&mut diagnostics)
        )?;
        ensure!(
            data.len() <= 2 * 1024 * 1024 && diagnostics.len() <= 8192,
            "inventory too large"
        );
        let status = process.wait().await?;
        ensure!(
            status.success(),
            "{action} ({status}): {}",
            String::from_utf8_lossy(&diagnostics).trim()
        );
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("database inventory timeout")??;
    let text = String::from_utf8(data)?;
    text.lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let fields = line.split('\t').map(str::to_owned).collect::<Vec<_>>();
            ensure!(fields.len() == columns, "unexpected {action} result");
            Ok(fields)
        })
        .collect()
}

/// Archives come only from the panel backup directory, scoped to a single engine.
pub(crate) fn archive_matches(engine: &str, name: &str) -> bool {
    let suffix = if engine == "postgresql" {
        ".dump"
    } else {
        ".sql"
    };
    name.len() <= 180
        && name
            .strip_prefix(&format!("{engine}-db-"))
            .and_then(|s| s.strip_suffix(suffix))
            .is_some_and(|s| {
                !s.is_empty()
                    && s.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-')
                    })
            })
}

pub async fn inventory(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    if !state.full_host_access {
        return Err(ApiError::forbidden(
            "local databases require Linux host access",
        ));
    }
    let cfg = state
        .catalog
        .load_installed_config(id)?
        .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
    let engine = cfg.id.as_str();
    let _guard = crate::catalog::checkout_lock().read().await;
    let pkg = state
        .catalog
        .installed_package(engine, &cfg.deployment, id)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if !pkg.capabilities.iter().any(|c| c == "database.sql") || cfg.deployment == "container" {
        return Err(ApiError::bad_request("not a native SQL instance"));
    }
    let (dir, script) =
        crate::catalog::runner::app_paths(&state, &pkg, Some(id)).map_err(ApiError::bad_request)?;
    let root = &state.layout.root;
    let (rows, accounts) = tokio::join!(
        inventory_rows(
            &dir,
            &script,
            root,
            "inventory",
            if engine == "postgresql" { 4 } else { 3 }
        ),
        inventory_rows(&dir, &script, root, "inventory_accounts", 3)
    );
    let rows = rows.map_err(|err| ApiError::bad_request(err.to_string()))?;
    let (accounts, warning) = match accounts {
        Ok(items) => (items, None),
        Err(err) => (Vec::new(), Some(err.to_string())),
    };
    let mut archives = Vec::new();
    for entry in std::fs::read_dir(&state.layout.backup_dir)
        .map_err(|e| ApiError::internal(e.to_string()))?
        .flatten()
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !archive_matches(engine, &name) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_file() && meta.len() > 0 {
            let modified = meta
                .modified()
                .ok()
                .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |m| m.as_secs());
            archives.push(json!({"name":name,"size":meta.len(),"modified":modified}));
        }
    }
    archives.sort_by_key(|a| std::cmp::Reverse(a["modified"].as_u64()));
    ok_value(json!({"databases":rows,"accounts":accounts,"warning":warning,"archives":archives}))
}
