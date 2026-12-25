//! SQLite handle shared by the whole panel, plus the settings table and the operation log.

mod migrations;

use anyhow::Result;
use rusqlite::{Connection, params};
use std::path::Path;
use std::sync::{Arc, Mutex};

/// One connection behind a mutex; clones share it.
#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    /// Opens (or creates) the database, applies pending migrations and runs startup upkeep.
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        migrations::run(&mut conn)?;
        startup_upkeep(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn with_conn<F, R>(&self, f: F) -> Result<R>
    where
        F: FnOnce(&Connection) -> Result<R>,
    {
        let guard = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("database mutex poisoned"))?;
        f(&guard)
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare("SELECT value FROM settings WHERE key = ?1")?;
            let mut rows = stmt.query(params![key])?;
            if let Some(row) = rows.next()? {
                Ok(Some(row.get(0)?))
            } else {
                Ok(None)
            }
        })
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        let now = chrono::Utc::now().timestamp();
        self.with_conn(|c| {
            c.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![key, value, now],
            )?;
            Ok(())
        })
    }

    /// Appends an audit row. Failures are ignored so auditing never fails a request.
    pub fn log_operation(
        &self,
        resource: &str,
        action: &str,
        target: &str,
        actor: &str,
        client_ip: &str,
        status: &str,
    ) {
        let now = chrono::Utc::now().timestamp();
        let _ = self.with_conn(|c| {
            c.execute(
                "INSERT INTO operation_logs (resource, action, target, actor, auth_type, client_ip, status, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'session', ?5, ?6, ?7)",
                params![resource, action, target, actor, client_ip, status, now],
            )?;
            Ok(())
        });
    }
}

/// Runs on every open, after migrations: drops expired sessions and restores the default
/// alert rules if a row is missing. Neither changes the schema, so neither is a migration.
fn startup_upkeep(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM sessions WHERE expires_at <= unixepoch()", [])?;
    for metric in ["cpu", "memory", "disk"] {
        conn.execute(
            "INSERT OR IGNORE INTO alert_rules (metric, threshold, enabled) VALUES (?1, 90.0, 0)",
            params![metric],
        )?;
    }
    Ok(())
}
