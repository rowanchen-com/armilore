//! SQL target validation and clients shared by websites, backups and profiles.

pub(crate) mod accounts;
pub(crate) mod bindings;
mod client;
pub(crate) mod creation;
pub(crate) mod diagnostics;
pub(crate) mod duplicate;
pub(crate) mod inventory;
pub(crate) mod redis;
pub(crate) mod target;
mod tools;
pub(crate) use client::{client_error, run_mysql, run_psql};

use crate::state::AppState;
use anyhow::{Result, ensure};
use serde::Deserialize;

pub(crate) fn validate_name(name: &str) -> Result<()> {
    if name.is_empty() {
        return Ok(());
    }
    ensure!(
        name.len() <= 64
            && !name.starts_with('-')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b)),
        "unsupported database name"
    );
    ensure!(
        !matches!(
            name.to_ascii_lowercase().as_str(),
            "mysql"
                | "sys"
                | "performance_schema"
                | "information_schema"
                | "template0"
                | "template1"
        ),
        "select a non-system database"
    );
    Ok(())
}

/// Only a deliberate instance selection may be passed to a client without a database name.
pub(crate) fn validate_backup_target(scope: &str, name: &str, whole_instance: bool) -> Result<()> {
    if scope != "database" {
        ensure!(
            !whole_instance && name.is_empty(),
            "unexpected SQL backup target"
        );
    } else {
        ensure!(
            whole_instance == name.is_empty(),
            "select a database or explicitly choose a whole-instance backup"
        );
        validate_name(name)?;
    }
    Ok(())
}

pub(crate) fn validate_database(engine: &str, name: &str) -> Result<()> {
    validate_name(name)?;
    ensure!(
        engine != "postgres" || name.len() <= 63,
        "PostgreSQL database names cannot exceed 63 bytes"
    );
    Ok(())
}

/// A dynamic selection covers user databases only. Explicit instance dumps remain separate.
pub(crate) fn application_database(engine: &str, name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    match engine {
        "mysql" => !matches!(
            name.to_ascii_lowercase().as_str(),
            "mysql" | "sys" | "performance_schema" | "information_schema"
        ),
        "postgres" => !matches!(name, "postgres" | "template0" | "template1"),
        _ => false,
    }
}

/// Non-secret fields shared by the connection editor, probes and pinned operations.
#[derive(Clone, Deserialize, serde::Serialize, PartialEq, Eq)]
pub(crate) struct Connection {
    pub engine: String,
    pub host: String,
    pub port: i64,
    pub username: String,
}

impl Connection {
    pub fn normalize(mut self) -> Result<Self> {
        self.engine = self.engine.trim().into();
        self.host = self.host.trim().into();
        self.username = self.username.trim().into();
        ensure!(
            !self.host.is_empty()
                && self.host.len() <= 253
                && self
                    .host
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-' | '_'))
                && (1..=65535).contains(&self.port)
                && matches!(self.engine.as_str(), "mysql" | "postgres" | "redis")
                && (!self.username.is_empty() || self.engine == "redis")
                && self.username.len() <= 128
                && !self.username.chars().any(char::is_control),
            "invalid engine, host, port or username"
        );
        Ok(self)
    }

    pub fn check_profile(&self, c: &rusqlite::Connection, profile: &str) -> Result<()> {
        let matches: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM database_profiles
             WHERE name=?1 AND engine=?2 AND host=?3 AND port=?4 AND username=?5)",
            rusqlite::params![profile, self.engine, self.host, self.port, self.username],
            |row| row.get(0),
        )?;
        ensure!(matches, "connection changed, refresh the profile list");
        Ok(())
    }

    fn sql_args(&self) -> Vec<String> {
        let mysql = self.engine == "mysql";
        let mut args = Vec::new();
        if mysql {
            // localhost otherwise selects a Unix socket and the client ignores -P.
            args.extend(["--no-defaults".into(), "--protocol=TCP".into()]);
        }
        args.extend([
            "-h".into(),
            self.host.clone(),
            if mysql { "-P" } else { "-p" }.into(),
            self.port.to_string(),
            if mysql { "-u" } else { "-U" }.into(),
            self.username.clone(),
        ]);
        args
    }
}

pub(crate) struct ProfileCreds {
    client_dir: Option<std::path::PathBuf>,
    pub connection: Connection,
    pub password: String,
    pub created_at: i64,
}

pub(crate) fn load_profile(state: &AppState, name: &str) -> Result<ProfileCreds> {
    use rusqlite::OptionalExtension;
    let (connection, password, created_at) = state.db.with_conn(|c| {
        c.query_row(
            "SELECT engine, host, port, username, password, created_at
             FROM database_profiles WHERE name = ?1",
            [name.trim()],
            |r| {
                Ok((
                    Connection {
                        engine: r.get(0)?,
                        host: r.get(1)?,
                        port: r.get(2)?,
                        username: r.get(3)?,
                    },
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| anyhow::anyhow!("database profile '{}' not found", name.trim()))
    })?;
    Ok(ProfileCreds::new(
        state,
        connection.normalize()?,
        password,
        created_at,
    ))
}

pub(crate) fn validate_sql_ident(raw: &str) -> Result<String> {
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

pub(crate) async fn verify_site_database(
    state: &AppState,
    profile: &str,
    name: &str,
    expected: Option<Connection>,
) -> Result<()> {
    ensure!(!name.is_empty(), "select one database");
    let db = load_profile(state, profile)?;
    validate_database(&db.connection.engine, name)?;
    ensure!(
        expected.as_ref().is_none_or(|p| p == &db.connection),
        "connection changed, refresh the profile list"
    );
    let inventory = db.databases().await?;
    ensure!(
        inventory.iter().any(|n| n == name),
        "database does not exist or the connection cannot access it"
    );
    Ok(())
}

impl ProfileCreds {
    pub(crate) fn new(
        state: &AppState,
        connection: Connection,
        password: String,
        created_at: i64,
    ) -> Self {
        Self {
            client_dir: tools::client_dir(state, &connection),
            connection,
            password,
            created_at,
        }
    }

    pub(crate) fn sql_command(&self, program: &str) -> std::process::Command {
        let mut cmd = tools::command(self.client_dir.as_deref(), program);
        cmd.args(self.connection.sql_args());
        if self.connection.engine == "mysql" {
            cmd.env("MYSQL_PWD", &self.password);
        } else {
            // Do not forward a saved password to a different host selected by libpq defaults.
            cmd.env_remove("PGHOSTADDR")
                .env_remove("PGSERVICE")
                .env("PGPASSWORD", &self.password);
            if self.password.is_empty() {
                cmd.env("PGPASSFILE", "/dev/null");
            }
        }
        cmd
    }

    pub(crate) async fn databases(&self) -> Result<Vec<String>> {
        match self.connection.engine.as_str() {
            "mysql" => Ok(run_mysql(self, "SHOW DATABASES;")
                .await?
                .lines()
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect()),
            "postgres" => {
                let rows = run_psql(
                    self,
                    "SELECT to_json(datname) FROM pg_database
                     WHERE NOT datistemplate AND datallowconn ORDER BY datname;",
                )
                .await?;
                rows.lines()
                    .map(|row| serde_json::from_str(row).map_err(Into::into))
                    .collect()
            }
            _ => anyhow::bail!("select a MySQL or PostgreSQL connection"),
        }
    }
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
