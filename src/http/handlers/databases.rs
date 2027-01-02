//! Database inventory from local application packages and saved remote connection profiles.

pub mod accounts;
pub mod diagnostics;
pub mod keys;
pub mod maintenance;
pub mod remote;

use crate::databases::{Connection, ProfileCreds, load_profile};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;
use std::time::Instant;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post};

    axum::Router::new()
        .route("/databases/{id}/inventory", get(inventory))
        .route("/databases/{id}/change", post(change_instance))
        .route(
            "/database-profiles",
            get(list_db_profiles).post(save_db_profile),
        )
        .route("/database-profiles/test", post(test_db_profile))
        .route("/database-profiles/{name}", delete(delete_db_profile))
        .route("/databases/ops/inventory", post(remote::remote_inventory))
        .route("/databases/ops/accounts/access", post(accounts::access))
        .route("/databases/ops/accounts/change", post(accounts::change))
        .route("/databases/ops/diagnostics", post(diagnostics::inspect))
        .route("/databases/ops/disconnect", post(diagnostics::disconnect))
        .route("/databases/ops/maintenance", post(maintenance::submit))
        .route("/databases/ops/console", post(console))
        .route("/databases/ops/keys/scan", post(keys::scan))
        .route("/databases/ops/keys/read", post(keys::read))
        .route("/databases/ops/keys/change", post(keys::change))
        .route("/databases/ops/create-db", post(remote::create_database))
        .route("/databases/ops/create-user", post(remote::create_user))
        .route("/databases/ops/slow-queries", post(remote::slow_queries))
}

async fn console(
    State(state): State<AppState>,
    crate::http::extract::AdminSession(user): crate::http::extract::AdminSession,
    headers: HeaderMap,
    Json(req): Json<crate::databases::console::Request>,
) -> ApiResult {
    let ip = client_ip(&headers);
    // Finish credential and configuration changes even after a client disconnect.
    let data = tokio::spawn(async move { req.run(&state, &user.username, &ip).await })
        .await
        .map_err(|_| ApiError::bad_request("database operation interrupted"))?
        .map_err(failure)?;
    let mut response = ok_value(data)?;
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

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
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

fn require_unlinked(c: &rusqlite::Connection, name: &str) -> anyhow::Result<()> {
    let linked: Option<String> = c.query_row(
        "SELECT primary_domain FROM websites WHERE json_extract(spec_json,'$.database.profile')=?1
         UNION ALL SELECT name FROM schedules
         WHERE action='object_backup' AND ((backup_scope='database' AND target=?1)
            OR (backup_scope='website' AND json_extract(website_database,'$.profile')=?1))
         UNION ALL SELECT s.name FROM schedules s JOIN schedule_database_targets d ON s.id=d.schedule_id
         WHERE d.profile=?1 LIMIT 1",
        [name],
        |r| r.get(0),
    ).optional()?;
    if let Some(label) = linked {
        anyhow::bail!("connection is still in use by {label}");
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct SaveDbProfileRequest {
    name: String,
    #[serde(flatten)]
    connection: Connection,
    expected: Option<Connection>,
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
    let Connection {
        host,
        username,
        engine,
        port,
    } = req
        .connection
        .normalize()
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    if name.is_empty()
        || name.len() > 128
        || matches!(name, "." | "..")
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
        || req.password.as_ref().is_some_and(|s| s.contains('\0'))
    {
        return Err(ApiError::bad_request("invalid connection name or password"));
    }
    let _backup = crate::ops::lock_resource("backup").await;
    let _sites = crate::sites::apply::lock().await;
    let _database = crate::ops::lock_resource("database").await;
    let created_at = state.db.with_conn(|c| {
        if req.edit {
            let original = req.expected.as_ref().ok_or_else(|| anyhow::anyhow!("missing original connection"))?;
            original.check_profile(c, name)?;
            let _server=crate::databases::bindings::exclusive(&original.host,original.port)?;
            let moved = original.engine != engine || original.host != host || original.port != port;
            if moved || original.username != username {
                require_unlinked(c, name)?;
            }
            anyhow::ensure!(req.password.is_some() || (!moved && original.username == username),
                "changed connections require a new password or an explicit clear");
            c.execute(
                "UPDATE database_profiles SET engine=?2,host=?3,port=?4,username=?5,password=COALESCE(?6,password)
                 WHERE name=?1",
                params![name, engine, host, port, username, req.password],
            )?;
        } else {
            let inserted = c.execute(
                "INSERT INTO database_profiles(name,engine,host,port,username,password,created_at)
                 VALUES(?1,?2,?3,?4,?5,COALESCE(?6,''),?7) ON CONFLICT(name) DO NOTHING",
                params![name, engine, host, port, username, req.password, Timestamp::now().as_second()],
            )?;
            anyhow::ensure!(inserted == 1, "connection name already exists");
        }
        Ok(c.query_row("SELECT created_at FROM database_profiles WHERE name=?1", [name], |r| r.get::<_, i64>(0))?)
    }).map_err(|e| ApiError::bad_request(e.to_string()))?;
    state.db.log_operation(
        "database",
        "save_profile",
        req.name.trim(),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "saved": true, "created_at": created_at }))
}

pub async fn delete_db_profile(
    State(state): State<AppState>,
    Path((_entrance, name)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(expected): Json<Connection>,
) -> ApiResult {
    let _backup = crate::ops::lock_resource("backup").await;
    let _sites = crate::sites::apply::lock().await;
    let _database = crate::ops::lock_resource("database").await;
    state
        .db
        .with_conn(|c| {
            expected.check_profile(c, &name)?;
            let _server = crate::databases::bindings::exclusive(&expected.host, expected.port)?;
            require_unlinked(c, &name)?;
            c.execute("DELETE FROM database_profiles WHERE name=?1", [&name])?;
            Ok(())
        })
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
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
    #[serde(flatten)]
    connection: Connection,
    profile: Option<String>,
    password: Option<String>,
}

pub async fn test_db_profile(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<TestDbProfileRequest>,
) -> ApiResult {
    let connection = req
        .connection
        .normalize()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let credentials = match req.profile {
        Some(name) => {
            let saved =
                load_profile(&state, &name).map_err(|e| ApiError::not_found(e.to_string()))?;
            if saved.connection != connection || req.password.is_some() {
                return Err(ApiError::bad_request(
                    "saved credentials require an unchanged connection",
                ));
            }
            saved
        }
        None => ProfileCreds::new(&state, connection, req.password.unwrap_or_default(), 0),
    };
    let c = &credentials.connection;
    let address = if c.host.contains(':') {
        format!("[{}]:{}", c.host, c.port)
    } else {
        format!("{}:{}", c.host, c.port)
    };
    let started = Instant::now();
    let result = credentials.probe().await;
    let latency_ms = started.elapsed().as_millis() as i64;
    state.db.log_operation(
        "database",
        "test_profile",
        &format!("{}@{}", c.engine, address),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    ok_value(json!({
        "reachable": result.is_ok(),
        "latency_ms": latency_ms,
        "engine": c.engine,
        "address": address,
        "error": result.err().map(|e| e.to_string())
    }))
}

fn instance_id(state: &AppState, id: i64) -> Result<String, ApiError> {
    crate::databases::target::instance_name(&state.db, id)?
        .ok_or_else(|| ApiError::not_found("database container not found"))
}

fn failure(error: anyhow::Error) -> ApiError {
    ApiError::bad_request(error.to_string())
}

pub async fn inventory(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    use crate::databases::{bindings::Bindings, inventory, redis, target};
    let _guard = crate::catalog::checkout_lock().read().await;
    let package = instance_id(&state, id)?;
    let pkg = target::instance_package(&state, &package, id).map_err(failure)?;
    if pkg.capabilities.iter().any(|c| c == "database.redis") {
        let (_, profile) = target::redis_instance(&state, id, &pkg).map_err(failure)?;
        let keyspaces = redis::inventory(&profile).await.map_err(failure)?;
        return ok_value(json!({"engine": "redis", "keyspaces": keyspaces}));
    }
    let source = target::sql_source(&state, id, &pkg).map_err(failure)?;
    let mut data = inventory::load(&pkg, &source).await.map_err(failure)?;
    let linked = Bindings::for_instance(&state.db, &source.profile().connection, id)?;
    data["linked_accounts"] = json!(linked.accounts);
    data["linked_databases"] = json!(linked.databases);
    ok_value(data)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeRequest {
    installed_at: i64,
    change: crate::databases::accounts::instance::Change,
}

async fn change_instance(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<ChangeRequest>,
) -> ApiResult {
    use crate::databases::{accounts::instance::Operation, target::Target};
    super::finish_change(async move {
        let change = req.change;
        let action = change.action.id();
        if [&change.user, &change.database]
            .iter()
            .any(|v| v.len() > 64 || v.chars().any(char::is_control))
        {
            return Err(ApiError::bad_request("invalid database or account"));
        }
        let _backup = if change.action == Operation::Drop {
            Some(crate::ops::lock_resource("backup").await)
        } else {
            None
        };
        let pinned = std::sync::Arc::new(Target::Instance(id).pin(&state).await.map_err(failure)?);
        if pinned.source.profile().created_at != req.installed_at {
            return Err(ApiError::conflict("database installation changed"));
        }
        let label = format!("{} / {} / {}", pinned.name, change.database, change.user);
        let result = change.apply(&state, id, pinned).await;
        state.db.log_operation(
            "database",
            action,
            &label,
            &user.username,
            &client_ip(&headers),
            if result.is_ok() { "success" } else { "failed" },
        );
        match result.map_err(failure)? {
            Some(backup_id) => ok_value(json!({"backup_id":backup_id})),
            None => ok_json(true),
        }
    })
    .await
}
