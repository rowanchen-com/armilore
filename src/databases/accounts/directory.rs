//! Re-read account identities before mutation. A MySQL name alone is ambiguous,
//! and PostgreSQL can reuse a dropped role's name with a different OID.
use super::{ProfileCreds, run_mysql, valid_host};
use crate::{databases::run_psql, db::Database};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize, Serialize, PartialEq)]
pub(crate) struct Identity {
    pub username: String,
    pub host: Option<String>,
    pub role_id: Option<u32>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct AccountRow {
    #[serde(flatten)]
    pub identity: Identity,
    pub login: Option<bool>,
    superuser: bool,
    pub protected: bool,
}

impl Identity {
    pub fn label(&self) -> String {
        match self.host.as_deref() {
            Some(host) => format!("{}@{host}", self.username),
            None => self.username.clone(),
        }
    }

    pub(super) fn supported(&self, engine: &str) -> bool {
        let user = &self.username;
        if user.is_empty()
            || !user
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        {
            return false;
        }
        let name = user.to_ascii_lowercase();
        match engine {
            "mysql" => {
                user.len() <= 32
                    && self.role_id.is_none()
                    && self.host.as_deref().is_some_and(valid_host)
                    && !matches!(
                        name.as_str(),
                        "root" | "mysql" | "mariadb" | "debian-sys-maint" | "rdsadmin"
                    )
                    && !name.starts_with("mysql.")
                    && !name.starts_with("mariadb.")
            }
            "postgres" => {
                user.len() <= 63
                    && self.host.is_none()
                    && self.role_id.is_some_and(|oid| oid >= 16384)
                    && !name.starts_with("pg_")
                    && !matches!(name.as_str(), "postgres" | "public")
            }
            _ => false,
        }
    }

    pub(crate) async fn resolve(&self, db: &Database, p: &ProfileCreds) -> Result<AccountRow> {
        let row = p
            .users(db)
            .await?
            .into_iter()
            .find(|row| row.identity == *self)
            .context("account changed, refresh the list")?;
        ensure!(
            !row.protected,
            "system, privileged or saved connection account"
        );
        Ok(row)
    }
}

impl ProfileCreds {
    pub(crate) async fn users(&self, db: &Database) -> Result<Vec<AccountRow>> {
        let conn = &self.connection;
        let mut users = match conn.engine.as_str() {
            "mysql" => mysql_users(self).await?,
            "postgres" => {
                let sql = "SELECT json_build_object('username',rolname,'role_id',oid::bigint,'login',rolcanlogin,
                    'superuser',rolsuper,'protected',rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication
                       OR rolbypassrls OR rolname IN (current_user,session_user))
                    FROM pg_catalog.pg_roles ORDER BY rolname;";
                let rows = run_psql(self, sql).await?;
                rows.lines()
                    .map(serde_json::from_str)
                    .collect::<serde_json::Result<Vec<AccountRow>>>()?
            }
            _ => bail!("account inventory requires MySQL or PostgreSQL"),
        };
        let linked = db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT host,username FROM database_profiles WHERE engine=?1 AND port=?2",
            )?;
            let mut rows = stmt.query(rusqlite::params![conn.engine, conn.port])?;
            let mut names = HashSet::<String>::new();
            while let Some(row) = rows.next()? {
                let host: String = row.get(0)?;
                if crate::databases::bindings::same_server(&host, &conn.host) {
                    names.insert(row.get(1)?);
                }
            }
            Ok(names)
        })?;
        for row in &mut users {
            row.protected |= !row.identity.supported(&conn.engine)
                || linked.contains(&row.identity.username)
                || row.identity.username == conn.username;
        }
        Ok(users)
    }
}

async fn mysql_users(p: &ProfileCreds) -> Result<Vec<AccountRow>> {
    // Account locking and role flags are not exposed by every mysql.user view.
    let sql = "SELECT LOWER(column_name) FROM information_schema.columns
        WHERE table_schema='mysql' AND table_name='user' AND column_name IN ('account_locked','is_role');";
    let columns = run_mysql(p, sql).await?;
    let login = if columns.lines().any(|s| s == "account_locked") {
        "IF(account_locked='N',1,0)"
    } else {
        "-1"
    };
    let role = if columns.lines().any(|s| s == "is_role") {
        "is_role='Y'"
    } else {
        "0"
    };
    // HEX preserves tabs and backslashes and avoids querying any password material.
    let output = run_mysql(
        p,
        &format!(
            "SELECT HEX(User),HEX(Host),IF(Super_priv='Y',1,0),{login},
         IF(Super_priv='Y' OR Grant_priv='Y' OR Create_user_priv='Y' OR {role}
            OR CONCAT(User,'@',Host)=CURRENT_USER(),1,0)
         FROM mysql.user ORDER BY User,Host;"
        ),
    )
    .await?;
    output
        .lines()
        .map(|line| {
            let fields: Vec<_> = line.split('\t').collect();
            ensure!(fields.len() == 5, "invalid MySQL account row");
            Ok(AccountRow {
                identity: Identity {
                    username: String::from_utf8(hex::decode(fields[0])?)?,
                    host: Some(String::from_utf8(hex::decode(fields[1])?)?),
                    role_id: None,
                },
                superuser: fields[2] == "1",
                login: match fields[3] {
                    "0" => Some(false),
                    "1" => Some(true),
                    _ => None,
                },
                protected: fields[4] != "0",
            })
        })
        .collect()
}
