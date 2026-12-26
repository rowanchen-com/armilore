//! Deep database management operations for saved MySQL, PostgreSQL, and Redis profiles:
//! list databases/users, create database, create user & grant privileges, slow query inspection.
//! Passwords are passed exclusively via process environment (`MYSQL_PWD` / `PGPASSWORD` /
//! `REDISCLI_AUTH`) and never interpolated into command-line arguments.

use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use tokio::process::Command;

struct ProfileCreds {
    engine: String,
    host: String,
    port: i64,
    username: String,
    password: String,
}

fn load_profile(state: &AppState, name: &str) -> Result<ProfileCreds> {
    state.db.with_conn(|c| {
        c.query_row(
            "SELECT engine, host, port, username, password FROM database_profiles WHERE name = ?1",
            [name.trim()],
            |r| {
                Ok(ProfileCreds {
                    engine: r.get(0)?,
                    host: r.get(1)?,
                    port: r.get(2)?,
                    username: r.get(3)?,
                    password: r.get(4)?,
                })
            },
        )
        .map_err(|_| anyhow::anyhow!("database profile '{}' not found", name.trim()))
    })
}

pub fn validate_sql_ident(raw: &str) -> Result<String> {
    let s = raw.trim();
    ensure!(
        !s.is_empty()
            && s.len() <= 64
            && s.as_bytes()[0].is_ascii_alphabetic()
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
        "SQL identifier must start with a letter and contain only [a-zA-Z0-9_]"
    );
    Ok(s.to_string())
}

async fn run_mysql(p: &ProfileCreds, sql: &str) -> Result<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(15),
        Command::new("mysql")
            .args([
                "-h",
                &p.host,
                "-P",
                &p.port.to_string(),
                "-u",
                &p.username,
                "--batch",
                "--skip-column-names",
                "-e",
                sql,
            ])
            .env("MYSQL_PWD", &p.password)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("mysql client timed out")?
    .context("mysql CLI client is not installed on this host")?;
    ensure!(
        out.status.success(),
        "mysql error: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn run_psql(p: &ProfileCreds, sql: &str) -> Result<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(15),
        Command::new("psql")
            .args([
                "-h",
                &p.host,
                "-p",
                &p.port.to_string(),
                "-U",
                &p.username,
                "-d",
                "postgres",
                "-X",
                "-w",
                "-At",
                "-F",
                "\t",
                "-c",
                sql,
            ])
            .env("PGPASSWORD", &p.password)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("psql client timed out")?
    .context("psql CLI client is not installed on this host")?;
    ensure!(
        out.status.success(),
        "psql error: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn run_redis(p: &ProfileCreds, args: &[&str]) -> Result<String> {
    let mut cmd = Command::new("redis-cli");
    cmd.args(["-h", &p.host, "-p", &p.port.to_string()])
        .args(args)
        .kill_on_drop(true);
    if !p.password.is_empty() {
        cmd.env("REDISCLI_AUTH", &p.password);
    }
    let out = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .context("redis-cli timed out")?
        .context("redis-cli is not installed on this host")?;
    ensure!(
        out.status.success(),
        "redis-cli error: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub(super) async fn verify_site_database(
    state: &AppState,
    profile: &str,
    name: &str,
) -> Result<()> {
    ensure!(!name.is_empty(), "select one database");
    crate::backup_engine::database::validate_name(name)?;
    let db = load_profile(state, profile)?;
    let inventory = match db.engine.as_str() {
        "mysql" => run_mysql(&db, "SHOW DATABASES").await?,
        "postgres" => {
            run_psql(
                &db,
                "SELECT datname FROM pg_database WHERE datistemplate=false AND datallowconn",
            )
            .await?
        }
        _ => anyhow::bail!("select a MySQL or PostgreSQL connection"),
    };
    ensure!(
        inventory.lines().any(|n| n == name),
        "database does not exist or the connection cannot access it"
    );
    Ok(())
}

#[derive(Deserialize)]
pub struct ProfileTargetRequest {
    profile: String,
}

pub async fn remote_inventory(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<ProfileTargetRequest>,
) -> ApiResult {
    let p = load_profile(&state, &req.profile).map_err(|e| ApiError::not_found(e.to_string()))?;
    match p.engine.as_str() {
        "mysql" => {
            let dbs_raw = run_mysql(&p, "SHOW DATABASES;")
                .await
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
            let users_raw = run_mysql(&p, "SELECT User, Host FROM mysql.user ORDER BY User;")
                .await
                .unwrap_or_default();
            let databases: Vec<String> = dbs_raw
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            let users: Vec<serde_json::Value> = users_raw
                .lines()
                .filter_map(|l| {
                    let mut parts = l.split('\t');
                    Some(json!({
                        "username": parts.next()?,
                        "host": parts.next().unwrap_or("%")
                    }))
                })
                .collect();
            ok_value(json!({ "engine": "mysql", "databases": databases, "users": users }))
        }
        "postgres" => {
            let dbs_raw = run_psql(
                &p,
                "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;",
            )
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
            let users_raw = run_psql(
                &p,
                "SELECT rolname, rolsuper FROM pg_roles ORDER BY rolname;",
            )
            .await
            .unwrap_or_default();
            let databases: Vec<String> = dbs_raw
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            let users: Vec<serde_json::Value> = users_raw
                .lines()
                .filter_map(|l| {
                    let mut parts = l.split('\t');
                    Some(json!({
                        "username": parts.next()?,
                        "host": if parts.next() == Some("t") { "superuser" } else { "role" }
                    }))
                })
                .collect();
            ok_value(json!({ "engine": "postgres", "databases": databases, "users": users }))
        }
        "redis" => {
            let info = run_redis(&p, &["INFO", "keyspace"])
                .await
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
            let keyspaces: Vec<String> = info
                .lines()
                .filter(|l| l.starts_with("db"))
                .map(str::to_string)
                .collect();
            ok_value(json!({ "engine": "redis", "databases": keyspaces, "users": [] }))
        }
        other => Err(ApiError::bad_request(format!(
            "unsupported engine: {other}"
        ))),
    }
}

#[derive(Deserialize)]
pub struct CreateDatabaseRequest {
    profile: String,
    database: String,
    #[serde(default = "default_charset")]
    charset: String,
}

fn default_charset() -> String {
    "utf8mb4".into()
}

pub async fn create_database(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateDatabaseRequest>,
) -> ApiResult {
    let p = load_profile(&state, &req.profile).map_err(|e| ApiError::not_found(e.to_string()))?;
    let db_name =
        validate_sql_ident(&req.database).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let charset = match req.charset.trim() {
        "utf8mb4" | "utf8" | "latin1" | "UTF8" => req.charset.trim(),
        _ => "utf8mb4",
    };
    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "database",
        "database",
        "create",
        &format!("{}:{db_name}", req.profile),
        &user.username,
        &ip,
        || async {
            match p.engine.as_str() {
                "mysql" => {
                    run_mysql(
                        &p,
                        &format!("CREATE DATABASE `{db_name}` CHARACTER SET {charset};"),
                    )
                    .await?;
                    Ok(())
                }
                "postgres" => {
                    run_psql(
                        &p,
                        &format!("CREATE DATABASE \"{db_name}\" ENCODING 'UTF8';"),
                    )
                    .await?;
                    Ok(())
                }
                _ => bail!("database creation is supported for mysql and postgres"),
            }
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "created": db_name }))
}

#[derive(Deserialize)]
pub struct CreateDbUserRequest {
    profile: String,
    username: String,
    password: String,
    #[serde(default)]
    database: String,
    #[serde(default = "default_host")]
    host: String,
    #[serde(default = "default_priv")]
    privilege: String,
}

fn default_host() -> String {
    "%".into()
}
fn default_priv() -> String {
    "all".into()
}

pub async fn create_user(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateDbUserRequest>,
) -> ApiResult {
    let p = load_profile(&state, &req.profile).map_err(|e| ApiError::not_found(e.to_string()))?;
    let db_user =
        validate_sql_ident(&req.username).map_err(|e| ApiError::bad_request(e.to_string()))?;
    if req.password.len() < 8
        || req.password.len() > 128
        || req
            .password
            .chars()
            .any(|c| c.is_control() || c == '\'' || c == '\\')
    {
        return Err(ApiError::bad_request(
            "password must be 8-128 characters without quotes or backslashes",
        ));
    }
    let host = req.host.trim();
    if host.is_empty()
        || host.len() > 64
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'%' | b'.' | b'-' | b':'))
    {
        return Err(ApiError::bad_request("invalid MySQL host pattern"));
    }
    let grant_db = if req.database.trim().is_empty() {
        None
    } else {
        Some(validate_sql_ident(&req.database).map_err(|e| ApiError::bad_request(e.to_string()))?)
    };
    let priv_sql = match req.privilege.trim().to_ascii_lowercase().as_str() {
        "readonly" => "SELECT",
        "readwrite" => "SELECT, INSERT, UPDATE, DELETE",
        _ => "ALL PRIVILEGES",
    };

    let ip = client_ip(&headers);
    crate::ops::run_audited(
        &state.db,
        "database",
        "database",
        "create",
        &format!("user:{db_user}@{}", req.profile),
        &user.username,
        &ip,
        || async {
            match p.engine.as_str() {
                "mysql" => {
                    let mut sql = format!(
                        "CREATE USER '{db_user}'@'{host}' IDENTIFIED BY '{}';",
                        req.password
                    );
                    if let Some(ref db) = grant_db {
                        sql.push_str(&format!(
                            " GRANT {priv_sql} ON `{db}`.* TO '{db_user}'@'{host}'; FLUSH PRIVILEGES;"
                        ));
                    }
                    run_mysql(&p, &sql).await?;
                    Ok(())
                }
                "postgres" => {
                    let mut sql = format!(
                        "CREATE ROLE \"{db_user}\" LOGIN PASSWORD '{}';",
                        req.password
                    );
                    if let Some(ref db) = grant_db {
                        sql.push_str(&format!(
                            " GRANT ALL PRIVILEGES ON DATABASE \"{db}\" TO \"{db_user}\";"
                        ));
                    }
                    run_psql(&p, &sql).await?;
                    Ok(())
                }
                _ => bail!("user management is supported for mysql and postgres"),
            }
        },
    )
    .await
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    ok_value(json!({ "created": db_user }))
}

pub async fn slow_queries(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<ProfileTargetRequest>,
) -> ApiResult {
    let p = load_profile(&state, &req.profile).map_err(|e| ApiError::not_found(e.to_string()))?;
    let output = match p.engine.as_str() {
        "mysql" => run_mysql(
            &p,
            "SHOW VARIABLES WHERE Variable_name IN ('slow_query_log','long_query_time','slow_query_log_file');",
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?,
        "postgres" => run_psql(
            &p,
            "SELECT pid, state, now() - query_start AS duration, left(query, 200) FROM pg_stat_activity WHERE state != 'idle' ORDER BY duration DESC LIMIT 20;",
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?,
        "redis" => run_redis(&p, &["SLOWLOG", "GET", "25"])
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?,
        other => return Err(ApiError::bad_request(format!("unsupported engine: {other}"))),
    };
    ok_value(json!({ "engine": p.engine, "output": output }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_sql_identifiers_strictly() {
        assert_eq!(validate_sql_ident("app_prod_01").unwrap(), "app_prod_01");
        assert!(validate_sql_ident("1bad").is_err());
        assert!(validate_sql_ident("db; DROP TABLE users").is_err());
        assert!(validate_sql_ident("db`evil").is_err());
    }
}
