//! Remote inventory, account grants and diagnostics for saved connections.

use crate::databases::{
    accounts::{Account, grantable},
    redis, run_mysql, run_psql,
    target::ProfileTargetRequest,
    validate_database, validate_sql_ident,
};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use anyhow::{Result, bail};
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct InventoryRequest {
    #[serde(flatten)]
    target: ProfileTargetRequest,
    #[serde(default)]
    include_users: bool,
}

pub async fn remote_inventory(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<InventoryRequest>,
) -> ApiResult {
    let p = req
        .target
        .load(&state)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let engine = p.connection.engine.as_str();
    if engine == "redis" {
        let keyspaces = redis::inventory(&p)
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        return ok_value(json!({ "engine":engine,"keyspaces":keyspaces }));
    }
    let databases = p
        .databases()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let selectable: Vec<_> = databases
        .iter()
        .filter(|n| validate_database(engine, n).is_ok())
        .collect();
    let backup_names: Vec<_> = selectable
        .iter()
        .copied()
        .filter(|n| crate::databases::application_database(engine, n))
        .collect();
    let unsupported: Vec<_> = databases
        .iter()
        .filter(|n| {
            crate::databases::application_database(engine, n)
                && validate_database(engine, n).is_err()
        })
        .collect();
    let grants: Vec<_> = databases.iter().filter(|n| grantable(engine, n)).collect();
    let users = if req.include_users {
        p.users(&state.db).await.ok()
    } else {
        None
    };
    ok_value(json!({
        "engine": engine, "databases": databases, "selectable": selectable,
        "backup_names":backup_names, "backup_unsupported":unsupported, "grantable": grants, "users": users
    }))
}

#[derive(Deserialize)]
pub struct Provision {
    #[serde(flatten)]
    pub(crate) database: CreateDatabaseRequest,
    pub(crate) account: Option<Account>,
}

#[derive(Deserialize)]
pub struct CreateDatabaseRequest {
    #[serde(flatten)]
    target: ProfileTargetRequest,
    database: String,
    #[serde(default = "default_charset")]
    charset: String,
}

fn default_charset() -> String {
    "utf8mb4".into()
}

impl CreateDatabaseRequest {
    pub(crate) async fn create(
        &self,
        state: &AppState,
        actor: &str,
        ip: &str,
        mut account: Option<&mut Account>,
    ) -> Result<String, ApiError> {
        let db_name =
            validate_sql_ident(&self.database).map_err(|e| ApiError::bad_request(e.to_string()))?;
        validate_database(&self.target.expected.engine, &db_name)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let charset = self.charset.trim().to_owned();
        if self.target.expected.engine == "mysql"
            && !matches!(charset.as_str(), "utf8mb4" | "utf8" | "latin1" | "UTF8")
        {
            return Err(ApiError::bad_request("unsupported MySQL character set"));
        }
        if let Some(account) = account.as_deref_mut() {
            account
                .for_database(&db_name, &self.target.expected.engine)
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
        }
        crate::ops::run_audited(
            &state.db,
            "database",
            crate::ops::Audit {
                scope: "database",
                action: "create",
                target: &format!("{}:{db_name}", self.target.profile),
                actor,
                ip,
            },
            || async {
                let p = self.target.load(state)?;
                if let Some(account) = account.as_deref() {
                    account.check_available(&p).await?;
                }
                match p.connection.engine.as_str() {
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

        Ok(db_name)
    }

    pub(crate) fn profile(&self) -> &str {
        self.target.profile.trim()
    }

    pub(crate) async fn create_account(
        &self,
        state: &AppState,
        actor: &str,
        ip: &str,
        account: &Account,
    ) -> Result<String, ApiError> {
        self.target.create_account(state, actor, ip, account).await
    }
}

pub async fn create_database(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(mut req): Json<Provision>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let ip = client_ip(&headers);
        // Profile edits/deletion take this lock before the database lock.
        // Keep the same connection across the two independently audited steps.
        let _profiles = crate::sites::apply::lock().await;
        let db_name = req
            .database
            .create(&state, &user.username, &ip, req.account.as_mut())
            .await?;
        // CREATE DATABASE cannot share a transaction with account DDL.
        // Keep the new database and report the exact step to retry.
        let account_error = match req.account {
            Some(account) => req
                .database
                .create_account(&state, &user.username, &ip, &account)
                .await
                .err()
                .map(|e| e.message),
            None => None,
        };
        ok_value(json!({ "created": db_name, "account_error":account_error }))
    })
    .await
}

#[derive(Deserialize)]
pub struct CreateDbUserRequest {
    #[serde(flatten)]
    target: ProfileTargetRequest,
    #[serde(flatten)]
    account: Account,
}

impl ProfileTargetRequest {
    async fn create_account(
        &self,
        state: &AppState,
        actor: &str,
        ip: &str,
        account: &Account,
    ) -> Result<String, ApiError> {
        let db_user = validate_sql_ident(&account.username)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        crate::ops::run_audited(
            &state.db,
            "database",
            crate::ops::Audit {
                scope: "database",
                action: "create_user",
                target: &format!("user:{db_user}@{}", self.profile),
                actor,
                ip,
            },
            || async {
                let p = self.load(state)?;
                account.create(&p).await
            },
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

        Ok(db_user)
    }
}

pub async fn create_user(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<CreateDbUserRequest>,
) -> ApiResult {
    crate::http::handlers::finish_change(async move {
        let db_user = req
            .target
            .create_account(&state, &user.username, &client_ip(&headers), &req.account)
            .await?;
        ok_value(json!({ "created": db_user }))
    })
    .await
}

pub async fn slow_queries(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<ProfileTargetRequest>,
) -> ApiResult {
    let p = req
        .load(&state)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if p.connection.engine != "redis" {
        return Err(ApiError::bad_request("select a Redis connection"));
    }
    let output = redis::slow_log(&p)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({ "engine": p.connection.engine, "output": output }))
}
