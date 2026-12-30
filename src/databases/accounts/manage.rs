//! Mutations always resolve an existing account against the selected server.
//! No raw statements, passwords or SQL client diagnostics are logged here.
use super::{
    Identity, Privilege, ProfileCreds, grantable,
    grants::{self, Grant},
    mysql_pattern, postgres, postgres_grant, run_mysql, validate_password,
};
use crate::db::Database;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum AccountChange {
    Grant {
        database: String,
        privilege: Privilege,
    },
    Revoke {
        database: String,
        confirmation: String,
    },
    Password {
        password: String,
    },
    Login {
        enable: bool,
    },
    Drop {
        confirmation: String,
    },
}

impl Identity {
    pub(super) fn mysql_name(&self) -> Result<String> {
        let host = self.host.as_deref().context("missing MySQL host")?;
        Ok(format!("'{}'@'{host}'", self.username))
    }

    pub async fn access(&self, store: &Database, p: &ProfileCreds, db: &str) -> Result<Vec<Grant>> {
        self.resolve(store, p).await?;
        ensure!(grantable(&p.connection.engine, db), "invalid grant target");
        grants::direct(p, self, db).await
    }
}

impl AccountChange {
    pub fn audit_action(&self) -> &'static str {
        match self {
            Self::Grant { .. } => "sql.grant",
            Self::Revoke { .. } => "sql.revoke",
            Self::Login { enable: true } => "sql.unlock",
            Self::Login { enable: false } => "sql.lock",
            Self::Password { .. } => "sql.password",
            Self::Drop { .. } => "sql.drop_user",
        }
    }

    pub fn database(&self) -> Option<&str> {
        match self {
            Self::Grant { database, .. } | Self::Revoke { database, .. } => Some(database),
            _ => None,
        }
    }

    pub async fn apply(&self, store: &Database, p: &ProfileCreds, id: &Identity) -> Result<()> {
        let current = id.resolve(store, p).await?;
        if let Some(db) = self.database() {
            ensure!(grantable(&p.connection.engine, db), "invalid grant target");
        }
        match self {
            Self::Revoke {
                database,
                confirmation,
            } => {
                ensure!(confirmation == database, "confirm the exact database name");
                ensure!(
                    !grants::direct(p, id, database).await?.is_empty(),
                    "no direct privileges to revoke"
                );
            }
            Self::Drop { confirmation } => {
                ensure!(*confirmation == id.label(), "confirm the exact account")
            }
            Self::Password { password } => validate_password(password)?,
            Self::Login { enable } => ensure!(
                current.login == Some(!*enable),
                "login state changed or unavailable"
            ),
            Self::Grant { .. } => {}
        }
        if let Some(oid) = id.role_id {
            self.postgres(p, &id.username, oid).await
        } else {
            self.mysql(p, id).await
        }
    }

    async fn mysql(&self, p: &ProfileCreds, id: &Identity) -> Result<()> {
        let account = id.mysql_name()?;
        let sql = match self {
            Self::Password { password } => {
                format!("ALTER USER {account} IDENTIFIED BY '{password}';")
            }
            Self::Login { enable } => {
                let state = if *enable { "UNLOCK" } else { "LOCK" };
                format!("ALTER USER {account} ACCOUNT {state};")
            }
            Self::Drop { .. } => format!("DROP USER {account};"),
            Self::Grant {
                database,
                privilege,
            } => {
                let pattern = mysql_pattern(p, database).await?;
                let permissions = privilege.tables();
                format!("USE `{database}`;\nGRANT {permissions} ON `{pattern}`.* TO {account};")
            }
            Self::Revoke { database, .. } => {
                let pattern = mysql_pattern(p, database).await?;
                format!("USE `{database}`;\nREVOKE ALL PRIVILEGES ON `{pattern}`.* FROM {account};")
            }
        };
        run_mysql(p, &sql).await?;
        Ok(())
    }

    async fn postgres(&self, p: &ProfileCreds, user: &str, oid: u32) -> Result<()> {
        let mut sql = format!(
            r#"SET LOCAL search_path=pg_catalog;
DO $identity$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE oid={oid} AND rolname='{user}'
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND rolname NOT IN (current_user,session_user)) THEN
        RAISE EXCEPTION 'role changed';
    END IF;
END;
$identity$;
"#
        );
        let change = match self {
            Self::Password { password } => format!("ALTER ROLE \"{user}\" PASSWORD '{password}';"),
            Self::Login { enable } => {
                let state = if *enable { "LOGIN" } else { "NOLOGIN" };
                format!("ALTER ROLE \"{user}\" {state};")
            }
            Self::Drop { .. } => format!("DROP ROLE \"{user}\";"),
            Self::Grant {
                database,
                privilege,
            } => postgres_grant(user, database, *privilege),
            Self::Revoke { database, .. } => grants::postgres_revoke(user, oid, database),
        };
        sql.push_str(&change);
        postgres(p, self.database().unwrap_or("postgres"), &sql, true).await?;
        Ok(())
    }
}
