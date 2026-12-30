//! Copy a linked database on its own server. No SQL file, CLI password or
//! cross-server import is involved. Never drop a database on error.
mod mysql;

use super::{
    Connection, ProfileCreds, accounts::Account, client, load_profile, validate_name,
    validate_sql_ident,
};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::time::Duration;

const COPY_TIMEOUT: Duration = Duration::from_secs(3600);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub profile: String,
    expected: Connection,
    database: String,
    account: Option<Account>,
}

pub(crate) struct Plan {
    _server: tokio::sync::OwnedMutexGuard<()>,
    credentials: ProfileCreds,
    pub profile: String,
    pub database: String,
    account: Option<Account>,
    create: String,
    data: Option<mysql::Tables>,
}

impl Request {
    /// The caller holds the website and database locks, in that order.
    pub async fn prepare(mut self, state: &AppState, source: &str) -> Result<Plan> {
        validate_name(source)?;
        let database = validate_sql_ident(&self.database)?;
        validate_name(&database)?;
        ensure!(
            !source.is_empty() && !source.eq_ignore_ascii_case(&database),
            "choose a different database name"
        );
        let credentials = load_profile(state, &self.profile)?;
        ensure!(
            credentials.connection == self.expected,
            "database connection changed; reopen the clone form"
        );
        let engine = self.expected.engine.as_str();
        let server = super::bindings::exclusive(&self.expected.host, self.expected.port)?;
        if let Some(a) = &mut self.account {
            a.for_database(&database, engine)?;
            a.check_available(&credentials).await?;
        }
        let inventory = credentials.databases().await?;
        ensure!(
            inventory.iter().any(|n| n == source),
            "source database unavailable"
        );
        ensure!(
            !inventory.iter().any(|n| n.eq_ignore_ascii_case(&database)),
            "database already exists"
        );
        let (create, data) = match engine {
            "postgres" => {
                ensure!(
                    source.len() <= 63
                        && database.len() <= 63
                        && source != "postgres"
                        && database != "postgres",
                    "select a non-system PostgreSQL database of at most 63 bytes"
                );
                let sessions = super::run_psql(
                    &credentials,
                    &format!("SELECT count(*) FROM pg_stat_activity WHERE datname='{source}';"),
                )
                .await?;
                ensure!(
                    sessions.trim() == "0",
                    "disconnect other sessions from the source PostgreSQL database before cloning"
                );
                // CREATE ... TEMPLATE is atomic and independently checks for other sessions.
                (
                    format!("CREATE DATABASE \"{database}\" TEMPLATE \"{source}\";"),
                    None,
                )
            }
            "mysql" => {
                let plan = mysql::Tables::prepare(&credentials, source).await?;
                (plan.create_sql(&database), Some(plan))
            }
            _ => bail!("site database cloning requires MySQL or PostgreSQL"),
        };
        Ok(Plan {
            _server: server,
            credentials,
            profile: self.profile,
            database,
            account: self.account,
            create,
            data,
        })
    }
}

impl Plan {
    pub async fn copy_database(&self, state: &AppState, actor: &str, ip: &str) -> Result<()> {
        let target = format!("{}:{}", self.profile, self.database);
        let result = self.copy().await;
        state.db.log_operation(
            "database",
            "clone",
            &target,
            actor,
            ip,
            if result.is_ok() { "success" } else { "failed" },
        );
        result.with_context(|| format!("database copy failed; check {target} before retrying"))
    }

    pub async fn grant_account(&self, state: &AppState, actor: &str, ip: &str) -> Result<()> {
        if let Some(account) = &self.account {
            let target = format!("{}:{}", self.profile, self.database);
            let result = account.create(&self.credentials).await;
            state.db.log_operation(
                "database",
                "create_user",
                &format!("user:{}@{}", account.username.trim(), self.profile),
                actor,
                ip,
                if result.is_ok() { "success" } else { "failed" },
            );
            result.with_context(|| {
                format!("database {target} copied; check the new account and its grants")
            })?;
        }
        Ok(())
    }

    async fn copy(&self) -> Result<()> {
        if let Some(tables) = &self.data {
            super::run_mysql(&self.credentials, &self.create).await?;
            tables
                .copy(&self.credentials, &self.database)
                .await
                .context("new database retained, data may be incomplete")?;
        } else {
            client::postgres_with_timeout(
                &self.credentials,
                "postgres",
                &self.create,
                false,
                COPY_TIMEOUT,
            )
            .await?;
        }
        Ok(())
    }
}
