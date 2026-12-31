//! Host-qualified MySQL accounts on an installed engine. SQL travels on stdin
//! through the pinned local client, using the same privilege rules as profiles.
use super::{Identity, Privilege, grants, validate_password};
use crate::databases::{application_database, diagnostics::Source};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) async fn account_rows(source: &Source) -> Result<Vec<Vec<String>>> {
    source.rows(None, "SELECT HEX(JSON_ARRAY(u.User, u.Host,
      COALESCE(GROUP_CONCAT(DISTINCT REPLACE(d.Db,CONCAT(CHAR(92),'_'),'_') ORDER BY d.Db SEPARATOR ', '),'-')))
      FROM mysql.user u LEFT JOIN mysql.db d ON u.User=d.User AND u.Host=d.Host
      WHERE u.User NOT IN ('root','mysql','mariadb','rdsadmin','')
        AND u.User NOT LIKE 'mysql.%' AND u.User NOT LIKE 'mariadb.%'
      GROUP BY u.User,u.Host ORDER BY u.User,u.Host").await
}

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
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Operation {
    Create,
    Provision,
    User,
    Password,
    Grant,
    Revoke,
    DropUser,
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
        }
    }
}

impl Change {
    pub(crate) async fn apply(&self, source: &Source) -> Result<()> {
        use Operation::*;
        ensure!(
            source.engine() == "mysql",
            "choose a MySQL-compatible instance"
        );
        let db = &self.database;
        if !matches!(self.action, Password | DropUser) {
            crate::backups::sql_batch::validate_native_name(db)?;
            ensure!(
                application_database("mysql", db),
                "choose an application database"
            );
        }
        let create = matches!(self.action, Create | Provision);
        let charset = self.charset.as_deref().unwrap_or("utf8mb4");
        ensure!(
            matches!(charset, "utf8mb4" | "utf8" | "latin1"),
            "unsupported MySQL character set"
        );
        let create_sql = format!("CREATE DATABASE `{db}` CHARACTER SET {charset};");
        if matches!(self.action, Create) {
            source.execute(None, &create_sql, TIMEOUT, false).await?;
            return Ok(());
        }
        let user = &self.user;
        crate::backups::sql_batch::validate_native_name(user)?;
        let host = self.host.as_deref().unwrap_or("localhost");
        let identity = Identity {
            username: user.clone(),
            host: Some(host.to_owned()),
            role_id: None,
        };
        ensure!(
            user.len() <= 31 && identity.supported("mysql"),
            "invalid or reserved MySQL account"
        );
        let adding = matches!(self.action, Provision | User);
        if adding {
            ensure!(
                matches!(host, "localhost" | "%") || host.parse::<std::net::IpAddr>().is_ok(),
                "select localhost, all hosts or an IP address"
            );
        }
        let account = identity.mysql_name()?;
        let found = source
            .execute(
                None,
                &format!(
                    "SELECT IF(Super_priv='N' AND Grant_priv='N' AND Create_user_priv='N',1,0)
            FROM mysql.user WHERE HEX(User)=HEX('{user}') AND Host='{host}';"
                ),
                TIMEOUT,
                false,
            )
            .await?;
        if adding {
            ensure!(found.trim().is_empty(), "account already exists");
        } else {
            ensure!(found.trim() == "1", "account changed or is protected");
        }
        let secret = self.password.as_deref().unwrap_or_default();
        if matches!(self.action, Provision | User | Password) {
            validate_password(secret)?;
        }
        let sql = match self.action {
            Password => format!("ALTER USER {account} IDENTIFIED BY '{secret}';"),
            DropUser => format!("DROP USER {account};"),
            Grant | Revoke | Provision | User => {
                let pattern = if db.contains('_') {
                    let mode = source
                        .execute(
                            None,
                            "SHOW GLOBAL VARIABLES WHERE Variable_name = 'partial_revokes';",
                            TIMEOUT,
                            false,
                        )
                        .await?;
                    grants::grant_pattern(db, &mode)?
                } else {
                    db.clone()
                };
                let mut sql = format!("USE `{db}`;\n");
                if adding {
                    sql.push_str(&format!("CREATE USER {account} IDENTIFIED BY '{secret}' ACCOUNT LOCK;\nSELECT 'account_locked';\n"));
                }
                if matches!(self.action, Revoke) {
                    sql.push_str(&format!(
                        "REVOKE ALL PRIVILEGES ON `{pattern}`.* FROM {account};"
                    ));
                } else {
                    let scope = self
                        .privilege
                        .context("select account privileges")?
                        .tables();
                    sql.push_str(&format!("GRANT {scope} ON `{pattern}`.* TO {account};"));
                }
                if adding {
                    sql.push_str(&format!("\nALTER USER {account} ACCOUNT UNLOCK;"));
                }
                sql
            }
            Create => unreachable!(),
        };
        if create {
            source.execute(None, &create_sql, TIMEOUT, false).await?;
        }
        if let Err(err) = source.execute(None, &sql, TIMEOUT, false).await {
            if create {
                anyhow::bail!("database created, account setup incomplete: {err}");
            }
            return Err(err);
        }
        Ok(())
    }
}
