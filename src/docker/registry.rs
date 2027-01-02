//! Registry metadata lives in SQLite. Docker CLI credentials are shared with
//! pull, push and Compose, so changes run under the same Docker resource lock.
mod config;
mod sync;

use crate::{config::Layout, credentials::Store, db::Database};
use anyhow::{Context, Result, ensure};
pub(crate) use config::import_existing;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

const HUB: &str = "docker.io";

#[derive(Serialize)]
pub(crate) struct Registry {
    id: i64,
    name: String,
    download_url: String,
    protocol: String,
    auth_enabled: bool,
    username: String,
    status: String,
    last_checked_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

impl Registry {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            name: row.get("name")?,
            download_url: row.get("download_url")?,
            protocol: row.get("protocol")?,
            auth_enabled: row.get("auth_enabled")?,
            username: row.get("username")?,
            status: row.get("status")?,
            last_checked_at: row.get("last_checked_at")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }
}

pub(crate) fn list(db: &Database) -> Result<Vec<Registry>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id,name,download_url,protocol,auth_enabled,username,status,last_checked_at,
                    created_at,updated_at FROM docker_registries ORDER BY id",
        )?;
        Ok(stmt
            .query_map([], Registry::read)?
            .collect::<rusqlite::Result<_>>()?)
    })
}

fn load(db: &Database, id: i64) -> Result<(Registry, String)> {
    db.with_conn(|conn| {
        conn.query_row("SELECT * FROM docker_registries WHERE id=?1", [id], |r| {
            Ok((Registry::read(r)?, r.get("password_encrypted")?))
        })
        .optional()?
        .context("registry not found")
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: Option<i64>,
    name: String,
    download_url: String,
    protocol: String,
    auth_enabled: bool,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

// Only an authority is accepted. A URL may contain userinfo, paths or query
// parameters, none of which belong in image names, CLI arguments or audits.
fn address(raw: &str) -> Option<String> {
    let raw = raw.trim().to_ascii_lowercase();
    let (host, port) = match raw.split_once(':') {
        Some((host, digits)) if digits.bytes().all(|b| b.is_ascii_digit()) => {
            (host, Some(digits.parse::<u16>().ok().filter(|n| *n > 0)?))
        }
        Some(_) => return None,
        None => (raw.as_str(), None),
    };
    // Docker treats a bare first component as a Hub namespace. A local
    // registry with a single-label DNS name needs an explicit port.
    if (port.is_none() && host != "localhost" && !host.contains('.'))
        || host.len() > 253
        || !host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return None;
    }
    match (host, port) {
        (_, Some(port)) => Some(format!("{host}:{port}")),
        ("index.docker.io" | "registry-1.docker.io", None) => Some(HUB.into()),
        _ => Some(host.to_owned()),
    }
}

fn valid_username(username: &str) -> bool {
    !username.trim().is_empty()
        && username.len() <= 256
        && !username.contains(':')
        && !username.chars().any(char::is_control)
}

fn valid_password(password: &str) -> bool {
    !password.trim().is_empty() && password.len() <= 16384 && !password.contains(['\r', '\n', '\0'])
}

fn credential_field(protocol: &str, host: &str, username: &str) -> String {
    format!("{protocol}://{host}/{username}")
}

impl Request {
    pub(crate) fn audit_target(&self) -> String {
        address(&self.download_url).unwrap_or_else(|| "invalid registry".into())
    }

    fn validate(&mut self, update: bool) -> Result<()> {
        ensure!(
            self.id.is_some() == update && self.id.is_none_or(|id| id > 0),
            "invalid registry id"
        );
        self.name = self.name.trim().to_owned();
        ensure!(
            (1..=128).contains(&self.name.chars().count())
                && !self.name.chars().any(char::is_control),
            "invalid registry name"
        );
        self.download_url = address(&self.download_url)
            .context("expected registry domain, localhost or host:port")?;
        ensure!(
            self.protocol == "https" || (self.protocol == "http" && self.download_url != HUB),
            "invalid registry protocol"
        );
        if self.auth_enabled {
            self.username = self.username.trim().to_owned();
            ensure!(
                valid_username(&self.username)
                    && ((update && self.password.is_empty()) || valid_password(&self.password)),
                "invalid registry credentials"
            );
        } else {
            self.username.clear();
            self.password.clear();
        }
        Ok(())
    }

    fn encrypted(&self, layout: &Layout, id: i64) -> Result<String> {
        if self.password.is_empty() {
            return Ok(String::new());
        }
        let field = credential_field(&self.protocol, &self.download_url, &self.username);
        Store::Registry.seal(layout, id, &field, &self.password)
    }

    // Called inside a transaction so the assigned row id can be bound into the
    // encryption context without ever passing the plaintext password to SQLite.
    fn insert(&self, conn: &Connection, layout: &Layout) -> Result<()> {
        let inserted = conn.execute(
            "INSERT INTO docker_registries(name,download_url,protocol,auth_enabled,username)
             VALUES(?1,?2,?3,?4,?5) ON CONFLICT(download_url) DO NOTHING",
            params![
                self.name,
                self.download_url,
                self.protocol,
                self.auth_enabled,
                self.username
            ],
        )?;
        ensure!(inserted == 1, "registry address already exists");
        let id = conn.last_insert_rowid();
        if !self.password.is_empty() {
            conn.execute(
                "UPDATE docker_registries SET password_encrypted=?2 WHERE id=?1",
                params![id, self.encrypted(layout, id)?],
            )?;
        }
        Ok(())
    }

    pub(crate) async fn save(mut self, db: &Database, layout: &Layout, update: bool) -> Result<()> {
        self.validate(update)?;
        let Some(id) = self.id else {
            return db.with_conn(|conn| {
                let tx = conn.unchecked_transaction()?;
                self.insert(&tx, layout)?;
                Ok(tx.commit()?)
            });
        };
        let (old, encrypted) = load(db, id)?;
        let moved = old.download_url != self.download_url || old.protocol != self.protocol;
        if old.download_url != self.download_url {
            let taken = db.with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM docker_registries WHERE download_url=?1)",
                    [&self.download_url],
                    |row| row.get::<_, bool>(0),
                )?)
            })?;
            ensure!(!taken, "registry address already exists");
        }
        let encrypted = if self.auth_enabled && self.password.is_empty() {
            ensure!(
                !moved
                    && old.auth_enabled
                    && self.username == old.username
                    && !encrypted.is_empty(),
                "enter credentials for this registry"
            );
            encrypted
        } else {
            self.encrypted(layout, id)?
        };
        let changed = moved
            || self.auth_enabled != old.auth_enabled
            || self.username != old.username
            || !self.password.is_empty();
        if changed && old.auth_enabled {
            config::logout(&old.download_url).await?;
        }
        db.with_conn(|conn| {
            let n = conn.execute(
                "UPDATE docker_registries SET name=?2, download_url=?3, protocol=?4,
                     auth_enabled=?5, username=?6, password_encrypted=?7, updated_at=unixepoch(),
                     status=CASE WHEN ?8 THEN 'unknown' ELSE status END,
                     last_checked_at=CASE WHEN ?8 THEN NULL ELSE last_checked_at END
                 WHERE id=?1",
                params![
                    id,
                    self.name,
                    self.download_url,
                    self.protocol,
                    self.auth_enabled,
                    self.username,
                    encrypted,
                    changed
                ],
            )?;
            ensure!(n == 1, "registry not found");
            Ok(())
        })
    }
}

pub(crate) async fn delete(db: &Database, id: i64) -> Result<()> {
    let (old, _) = load(db, id)?;
    if old.auth_enabled {
        config::logout(&old.download_url).await?;
    }
    db.with_conn(|conn| {
        let n = conn.execute("DELETE FROM docker_registries WHERE id=?1", [id])?;
        ensure!(n == 1, "registry not found");
        Ok(())
    })
}

pub(crate) async fn synchronize(db: &Database, layout: &Layout, id: i64) -> Result<()> {
    let (registry, encrypted) = load(db, id)?;
    let result = sync::check(&registry, layout, &encrypted).await;
    let status = if result.is_ok() { "online" } else { "failed" };
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE docker_registries SET status=?2, last_checked_at=unixepoch(), updated_at=unixepoch() WHERE id=?1",
            params![id,status],
        )?;
        ensure!(n == 1, "registry not found");
        Ok(())
    })?;
    result
}
