//! Container actions use the same validated role and grant operations as saved profiles.
use super::{Account, AccountChange, Identity, Privilege, grantable};
use crate::{
    backups::sql_batch,
    databases::{
        bindings::Bindings, creation::Existing, diagnostics::Source, run_mysql, run_psql,
        target::Pinned,
    },
    ops,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    pub action: Operation,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub database: String,
    host: Option<String>,
    charset: Option<String>,
    password: Option<String>,
    privilege: Option<Privilege>,
    #[serde(default)]
    confirmation: String,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Operation {
    Create,
    Provision,
    User,
    Password,
    Grant,
    Revoke,
    DropUser,
    Drop,
}

impl Operation {
    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Provision => "provision",
            Self::User => "user",
            Self::Password => "password",
            Self::Grant => "grant",
            Self::Revoke => "revoke",
            Self::DropUser => "drop-user",
            Self::Drop => "drop",
        }
    }
}

impl Change {
    pub(crate) async fn apply(
        self,
        state: &AppState,
        id: i64,
        pin: Arc<Pinned>,
    ) -> Result<Option<i64>> {
        use Operation::*;
        let p = pin.source.profile();
        let db = &self.database;
        let engine = pin.source.engine();
        let mysql = engine == "mysql";
        ensure!(
            matches!(engine, "mysql" | "postgres"),
            "unsupported SQL engine"
        );
        if !matches!(self.action, Password | DropUser) {
            ensure!(grantable(engine, db), "select an application database");
        }
        if self.action == Drop {
            ensure!(self.confirmation == *db, "confirm the selected database");
            return remove(state, id, pin, db).await.map(Some);
        }

        let _sql = ops::lock_resource("database").await;
        let create = matches!(self.action, Create | Provision);
        let adding = matches!(self.action, Provision | User);
        if self.action != Create {
            ensure!(
                !self.user.is_empty() && self.user.trim() == self.user,
                "select an account"
            );
            let linked = Bindings::for_instance(&state.db, &p.connection, id)?;
            ensure!(
                !linked.accounts.contains(&self.user),
                "account is used by a saved connection"
            );
        }
        let account = if adding {
            if mysql {
                let host = self.host.as_deref().unwrap_or("localhost");
                ensure!(
                    matches!(host, "localhost" | "%") || host.parse::<std::net::IpAddr>().is_ok(),
                    "select localhost, all hosts or an IP address"
                );
            }
            let account = Account {
                username: self.user.clone(),
                password: self.password.clone().context("missing password")?,
                database: db.clone(),
                host: self.host.clone(),
                privilege: self.privilege.context("select account privileges")?,
            };
            account.check_available(p).await?;
            Some(account)
        } else {
            None
        };
        if create {
            if mysql {
                let charset = self.charset.as_deref().unwrap_or("utf8mb4");
                ensure!(
                    matches!(charset, "utf8mb4" | "utf8" | "latin1"),
                    "unsupported MySQL character set"
                );
                run_mysql(
                    p,
                    &format!("CREATE DATABASE `{db}` CHARACTER SET {charset};"),
                )
                .await?;
            } else {
                pin.source.create_empty(db, None).await?;
            }
        }
        if let Some(account) = account {
            if let Err(e) = account.create(p).await {
                if create {
                    anyhow::bail!("database created, account setup incomplete: {e}");
                }
                return Err(e);
            }
            return Ok(None);
        }
        if self.action == Create {
            return Ok(None);
        }

        // Resolve PostgreSQL OIDs and exact MySQL user/host pairs again before
        // applying the change, including the shared privileged-account checks.
        let identity = p
            .users(&state.db)
            .await?
            .into_iter()
            .map(|row| row.identity)
            .find(|row| row.username == self.user && row.host == self.host)
            .context("database account changed, refresh the list")?;
        self.account_change(&identity)?
            .apply(&state.db, p, &identity)
            .await?;
        Ok(None)
    }

    fn account_change(self, id: &Identity) -> Result<AccountChange> {
        Ok(match self.action {
            Operation::Password => AccountChange::Password {
                password: self.password.context("missing password")?,
            },
            Operation::DropUser => {
                ensure!(
                    self.confirmation == id.username,
                    "confirm the selected account"
                );
                AccountChange::Drop {
                    confirmation: id.label(),
                }
            }
            Operation::Grant => AccountChange::Grant {
                database: self.database,
                privilege: self.privilege.context("select account privileges")?,
            },
            Operation::Revoke => AccountChange::Revoke {
                database: self.database,
                confirmation: self.confirmation,
            },
            _ => anyhow::bail!("invalid account change"),
        })
    }
}

async fn removable(state: &AppState, source: &Source, name: &str) -> Result<Existing> {
    Bindings::for_database(&state.db, &source.profile().connection, name)?.ensure_unused()?;
    let settings = source
        .database_settings(name)
        .await?
        .context("database not found")?;
    let sql = if source.engine() == "mysql" {
        "SELECT HEX(CAST(COUNT(*) AS CHAR)) FROM information_schema.PROCESSLIST
            WHERE DB=DATABASE() AND ID<>CONNECTION_ID()"
    } else {
        "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()"
    };
    ensure!(
        source.rows::<u64>(Some(name), sql).await? == [0],
        "database is still in use"
    );
    Ok(settings)
}

// Hold the same instance and endpoint across the verified logical backup and DROP.
// Recheck dependencies under the website and schedule locks just before mutation.
async fn remove(state: &AppState, id: i64, pin: Arc<Pinned>, name: &str) -> Result<i64> {
    let source = &pin.source;
    let settings = removable(state, source, name).await?;
    let backup_id = sql_batch::safety_copy(state, id, pin.clone(), name, None).await?;
    let _sites = crate::sites::apply::lock().await;
    let _sql = ops::lock_resource("database").await;
    let _schedules = ops::lock_resource("schedules").await;
    ensure!(
        removable(state, source, name).await? == settings,
        "database changed during backup"
    );
    if source.engine() == "mysql" {
        run_mysql(source.profile(), &format!("DROP DATABASE `{name}`;")).await?;
    } else {
        run_psql(source.profile(), &format!("DROP DATABASE \"{name}\";")).await?;
    }
    ensure!(
        source.database_settings(name).await?.is_none(),
        "database still present after removal"
    );
    Ok(backup_id)
}
