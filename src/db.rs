//! SQLite handle shared by the whole panel, plus the settings table and the operation log.

use anyhow::{Result, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use std::path::Path;
use std::sync::{Arc, Mutex};

// SQLite file identifier for the Armilore 0.0.1 data format. Opening an
// existing file never changes its schema, and pre-release databases use a
// different identifier so they cannot be mistaken for the first stable format.
const APPLICATION_ID: i32 = 0x4152_4d31;

pub(crate) fn require_panel_database(conn: &Connection) -> Result<()> {
    let id: i32 = conn.pragma_query_value(None, "application_id", |row| row.get(0))?;
    ensure!(
        id == APPLICATION_ID,
        "unsupported database format; use a fresh Armilore data directory"
    );
    Ok(())
}

fn initialize(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx
        .prepare("SELECT 1 FROM sqlite_schema LIMIT 1")?
        .exists([])?
    {
        require_panel_database(&tx)?;
    } else {
        tx.execute_batch(include_str!("db/schema.sql"))?;
        tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    }
    tx.commit()?;
    Ok(())
}

/// One connection behind a mutex; clones share it.
#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    /// Create the schema once in an empty database and expire old sessions.
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        initialize(&mut conn)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.execute("DELETE FROM sessions WHERE expires_at <= unixepoch()", [])?;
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
        let now = jiff::Timestamp::now().as_second();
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
        if let Err(err) = self.try_log_operation(resource, action, target, actor, client_ip, status)
        {
            tracing::error!("failed to write audit record for {resource}/{action}: {err}");
        }
    }

    /// A service restart must not race or silently skip the initiating audit.
    pub(crate) fn try_log_operation(
        &self,
        resource: &str,
        action: &str,
        target: &str,
        actor: &str,
        client_ip: &str,
        status: &str,
    ) -> Result<i64> {
        let now = jiff::Timestamp::now().as_second();
        let auth_type = if actor.starts_with("token:") {
            "token"
        } else if actor.starts_with("mcp:") {
            "mcp"
        } else {
            "session"
        };
        self.with_conn(|c| {
            c.execute(
                "INSERT INTO operation_logs (resource, action, target, actor, auth_type, client_ip, status, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?8, ?5, ?6, ?7)",
                params![resource, action, target, actor, client_ip, status, now,auth_type],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn log_panel_login(
        &self,
        username: &str,
        client_ip: &str,
        user_agent: &str,
        status: &str,
        reason: &str,
    ) {
        let now = jiff::Timestamp::now().as_second();
        let location = classify_ip_location(client_ip);
        let ua: String = user_agent.chars().take(512).collect();
        let _ = self.with_conn(|c| {
            c.execute(
                "INSERT INTO panel_login_logs (username, client_ip, location, user_agent, status, reason, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![username, client_ip, location, ua, status, reason, now],
            )?;
            Ok(())
        });
    }
}

/// Classifies loopback / RFC1918 / ULA addresses locally without external network lookups.
pub fn classify_ip_location(ip_raw: &str) -> String {
    let trimmed = ip_raw.trim().trim_matches(|c| c == '[' || c == ']');
    let Ok(ip) = trimmed.parse::<std::net::IpAddr>() else {
        return String::new();
    };
    match ip {
        std::net::IpAddr::V4(v4) => {
            if v4.is_loopback() {
                "Localhost".to_string()
            } else if v4.is_private() || v4.is_link_local() {
                "LAN".to_string()
            } else {
                String::new()
            }
        }
        std::net::IpAddr::V6(v6) => {
            if v6.is_loopback() {
                "Localhost".to_string()
            } else {
                let seg0 = v6.segments()[0];
                if (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 {
                    "LAN".to_string()
                } else {
                    String::new()
                }
            }
        }
    }
}
