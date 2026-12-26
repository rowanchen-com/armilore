//! A named database and an entire server profile are different restore targets.
//! Keep the original target pinned for the dump, pre-restore copy and import.
use super::{stream_sql_dump_gzip, stream_sql_restore};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use std::path::Path;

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
        "system databases cannot be selected for individual restore"
    );
    Ok(())
}

pub(super) struct Profile {
    engine: String,
    host: String,
    port: i64,
    user: String,
    password: String,
    created: i64,
    database: String,
}

impl Profile {
    pub(super) fn load(state: &AppState, name: &str, database: &str) -> Result<Self> {
        validate_name(database)?;
        state.db.with_conn(|c|Ok(c.query_row(
            "SELECT engine,host,port,username,password,created_at FROM database_profiles WHERE name=?1",
            [name.trim()],|r|Ok(Self{engine:r.get(0)?,host:r.get(1)?,port:r.get(2)?,user:r.get(3)?,password:r.get(4)?,created:r.get(5)?,database:database.into()})
        )?))
    }
    pub(super) fn identity(&self) -> String {
        format!(
            "{}:{}:{}:{}",
            self.created, self.engine, self.host, self.port
        )
    }
    pub(super) fn engine(&self) -> &str {
        &self.engine
    }

    fn args(&self) -> Vec<String> {
        let mysql = self.engine == "mysql";
        vec![
            "-h".into(),
            self.host.clone(),
            if mysql { "-P" } else { "-p" }.into(),
            self.port.to_string(),
            if mysql { "-u" } else { "-U" }.into(),
            self.user.clone(),
        ]
    }

    pub(super) fn dump(&self, path: &Path, task: Option<i64>) -> Result<()> {
        let mut args = self.args();
        let (bin, key) = match self.engine.as_str() {
            "mysql" => {
                args.extend(["--single-transaction".into(), "--quick".into()]);
                if self.database.is_empty() {
                    args.push("--all-databases".into());
                } else {
                    args.extend([
                        "--routines".into(),
                        "--events".into(),
                        "--triggers".into(),
                        self.database.clone(),
                    ]);
                }
                ("mysqldump", "MYSQL_PWD")
            }
            "postgres" => {
                args.push("--no-password".into());
                if self.database.is_empty() {
                    ("pg_dumpall", "PGPASSWORD")
                } else {
                    args.extend([
                        "--clean".into(),
                        "--if-exists".into(),
                        "--format=plain".into(),
                        "-d".into(),
                        self.database.clone(),
                    ]);
                    ("pg_dump", "PGPASSWORD")
                }
            }
            _ => bail!("only mysql and postgres profiles support SQL backup"),
        };
        stream_sql_dump_gzip(bin, &args, key, &self.password, path, task)
    }

    pub(super) fn restore(&self, path: &Path) -> Result<()> {
        let mut args = self.args();
        let (bin, key) = match self.engine.as_str() {
            "mysql" => {
                args.push("--binary-mode".into());
                if !self.database.is_empty() {
                    args.push(self.database.clone());
                }
                ("mysql", "MYSQL_PWD")
            }
            "postgres" => {
                args.extend([
                    "-X".into(),
                    "-w".into(),
                    "-v".into(),
                    "ON_ERROR_STOP=1".into(),
                    "-d".into(),
                ]);
                if self.database.is_empty() {
                    args.push("postgres".into());
                } else {
                    // No CREATE DATABASE or cross-database reconnects in this format.
                    args.extend([
                        self.database.clone(),
                        "--single-transaction".into(),
                        "-f".into(),
                        "-".into(),
                    ]);
                }
                ("psql", "PGPASSWORD")
            }
            _ => bail!("only mysql and postgres profiles support SQL restore"),
        };
        stream_sql_restore(bin, &args, key, &self.password, path)
    }
}
