//! Account grants for SQL profiles and containers. Only validated identifiers and fixed privilege lists enter SQL.
use super::{ProfileCreds, client::postgres, run_mysql, validate_name, validate_sql_ident};
use anyhow::{Result, bail, ensure};
use serde::Deserialize;
mod directory;
mod grants;
pub(crate) mod instance;
mod manage;
pub(crate) use directory::Identity;
use grants::{mysql_pattern, postgres_grant};
pub(crate) use manage::AccountChange;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Privilege {
    #[default]
    ReadOnly,
    ReadWrite,
    All,
}

impl Privilege {
    fn tables(self) -> &'static str {
        match self {
            Self::ReadOnly => "SELECT",
            Self::ReadWrite => "SELECT, INSERT, UPDATE, DELETE",
            Self::All => "ALL PRIVILEGES",
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Account {
    pub username: String,
    password: String,
    #[serde(default)]
    database: String,
    host: Option<String>,
    #[serde(default)]
    privilege: Privilege,
}

pub(crate) fn grantable(engine: &str, name: &str) -> bool {
    !name.is_empty()
        && validate_name(name).is_ok()
        && (engine == "mysql" || (engine == "postgres" && name.len() <= 63 && name != "postgres"))
}

fn network_host(host: &str) -> bool {
    let Some((address, mask)) = host.split_once('/') else {
        return false;
    };
    let (Ok(address), Ok(mask)) = (
        address.parse::<std::net::Ipv4Addr>(),
        mask.parse::<std::net::Ipv4Addr>(),
    ) else {
        return false;
    };
    let bits = u32::from(mask);
    bits != 0
        && bits.leading_ones() + bits.trailing_zeros() == 32
        && u32::from(address) & !bits == 0
}

fn valid_host(host: &str) -> bool {
    host == "%"
        || network_host(host)
        || (!host.is_empty()
            && host.len() <= 255
            && host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':')))
}

fn validate_password(password: &str) -> Result<()> {
    ensure!(
        (8..=128).contains(&password.len())
            && !password
                .chars()
                .any(|c| c.is_control() || matches!(c, '\'' | '\\')),
        "password must be 8–128 bytes without control characters, single quotes or backslashes"
    );

    Ok(())
}

impl Account {
    pub(crate) fn for_database(&mut self, name: &str, engine: &str) -> Result<()> {
        self.database = name.to_owned();
        self.validate(engine).map(|_| ())
    }

    fn validate(&self, engine: &str) -> Result<String> {
        let user = validate_sql_ident(&self.username)?;
        let name = user.to_ascii_lowercase();
        ensure!(
            match engine {
                "mysql" => !matches!(name.as_str(), "root" | "mysql" | "mariadb" | "rdsadmin"),
                "postgres" =>
                    !matches!(name.as_str(), "postgres" | "public") && !name.starts_with("pg_"),
                _ => false,
            },
            "reserved database account"
        );
        validate_password(&self.password)?;
        ensure!(
            self.database.is_empty() || grantable(engine, &self.database),
            "invalid grant target"
        );
        match engine {
            "mysql" => {
                ensure!(user.len() <= 32, "MySQL usernames cannot exceed 32 bytes");
                let host = self.host.as_deref().unwrap_or("localhost").trim();
                ensure!(valid_host(host), "select localhost, an address or %");
            }
            "postgres" => {
                ensure!(
                    user.len() <= 63,
                    "PostgreSQL role names cannot exceed 63 bytes"
                );
            }
            _ => bail!("accounts require MySQL or PostgreSQL"),
        }
        Ok(user)
    }

    pub(crate) async fn check_available(&self, p: &ProfileCreds) -> Result<()> {
        let user = self.validate(&p.connection.engine)?;
        let result = if p.connection.engine == "mysql" {
            let host = self.host.as_deref().unwrap_or("localhost").trim();
            let sql = format!(
                "SELECT EXISTS(SELECT 1 FROM mysql.user
                 WHERE HEX(User)=HEX('{user}') AND Host='{host}');"
            );
            run_mysql(p, &sql).await?
        } else {
            super::run_psql(
                p,
                &format!(
                    "SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='{user}')::int;"
                ),
            )
            .await?
        };
        ensure!(result.trim() == "0", "database account already exists");
        Ok(())
    }

    pub async fn create(&self, p: &ProfileCreds) -> Result<()> {
        let user = self.validate(&p.connection.engine)?;
        match p.connection.engine.as_str() {
            "mysql" => self.mysql(p, &user).await,
            "postgres" => self.postgres(p, &user).await,
            _ => bail!("accounts require MySQL or PostgreSQL"),
        }
    }

    async fn mysql(&self, p: &ProfileCreds, user: &str) -> Result<()> {
        let host = self.host.as_deref().unwrap_or("localhost").trim();
        let account = format!("'{user}'@'{host}'");
        let create = format!("CREATE USER {account} IDENTIFIED BY '{}'", self.password);
        if self.database.is_empty() {
            run_mysql(p, &format!("{create};")).await?;
            return Ok(());
        }

        let db = &self.database;
        let pattern = mysql_pattern(p, db).await?;
        // USE fails before account creation on a missing database. The batch stops on first error.
        // MySQL account DDL commits implicitly, so only unlock after the grant succeeds.
        let sql = format!(
            "USE `{db}`;\n{create} ACCOUNT LOCK;\nSELECT 'account_locked';\nGRANT {} ON `{pattern}`.* TO {account};\nALTER USER {account} ACCOUNT UNLOCK;",
            self.privilege.tables()
        );
        run_mysql(p, &sql).await?;
        Ok(())
    }

    async fn postgres(&self, p: &ProfileCreds, user: &str) -> Result<()> {
        let mut sql = format!(
            "SET LOCAL search_path = pg_catalog;\nCREATE ROLE \"{user}\" LOGIN PASSWORD '{}';\n",
            self.password
        );
        let db = if self.database.is_empty() {
            "postgres"
        } else {
            let db = &self.database;
            sql.push_str(&postgres_grant(user, db, self.privilege));
            db.as_str()
        };
        postgres(p, db, &sql, true).await?;
        Ok(())
    }
}
