//! SQLite handle shared by the whole panel, plus the settings table and the operation log.

use anyhow::{Result, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use std::path::Path;
use std::sync::{Arc, Mutex};

// Test builds can share this identifier even when their schemas differ.
const APPLICATION_ID: i32 = 0x4152_4d31;
const AUTHORITIES: &str = include_str!("db/certificate_authorities.sql");
const SCHEMA: &str = concat!(
    include_str!("db/certificate_authorities.sql"),
    include_str!("db/schema.sql")
);

pub(crate) fn require_panel_database(conn: &Connection) -> Result<()> {
    let id: i32 = conn.pragma_query_value(None, "application_id", |row| row.get(0))?;
    ensure!(
        id == APPLICATION_ID,
        "unsupported database format; use a fresh Armilore data directory"
    );
    Ok(())
}

// Check the affected tables at startup, before session cleanup or background jobs.
fn check_startup_schema(conn: &Connection) -> Result<()> {
    let (library, scripts, schedules): (bool, bool, String) = conn.query_row(
        "SELECT
            (SELECT count(*) = 3 FROM pragma_table_info('terminal_libraries')
             WHERE name IN ('user_id', 'revision', 'payload')),
            (SELECT count(*) = 2 FROM pragma_table_info('schedule_scripts')
             WHERE name IN ('schedule_id', 'payload')),
            COALESCE((SELECT sql FROM main.sqlite_schema
                      WHERE type = 'table' AND name = 'schedules'), '')",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let mut mismatches = Vec::new();
    for (table, column) in [
        ("schedules", "instance_database"),
        ("backup_records", "instance_inventory"),
    ] {
        if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            [table, column],
            |r| r.get::<_, bool>(0),
        )? {
            mismatches.push(table);
        }
    }
    let installs: String = conn.query_row(
        "SELECT COALESCE((SELECT sql FROM sqlite_schema
                          WHERE type='table' AND name='app_installs'), '')",
        [],
        |row| row.get(0),
    )?;
    let contract: String = installs.split_ascii_whitespace().collect();
    if !contract.contains("CHECK(deployment='container')")
        || !contract.contains("'managed:'||name||':'||id")
    {
        mismatches.push("app_installs");
    }
    if !library {
        mismatches.push("terminal_libraries");
    }
    if !scripts {
        mismatches.push("schedule_scripts");
    }
    let compact: String = schedules.split_ascii_whitespace().collect();
    let actions = compact
        .split_once("CHECK(actionIN(")
        .and_then(|(_, tail)| tail.split_once(')'))
        .map_or("", |(values, _)| values);
    if ["'shell'", "'log_cleanup'", "'cert_renew'"]
        .iter()
        .any(|action| !actions.contains(*action))
    {
        mismatches.push("schedules.action CHECK");
    }
    ensure!(
        mismatches.is_empty(),
        "Armilore database schema mismatch ({}). Earlier test databases are not migrated. \
         Use the matching build or start with a fresh data directory.",
        mismatches.join(", ")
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
        check_startup_schema(&tx)?;
        tx.execute_batch(AUTHORITIES)?;
        for (table, name, statement) in [
            (
                "certificates",
                "ca_id",
                "ALTER TABLE certificates ADD COLUMN ca_id INTEGER REFERENCES certificate_authorities(id) ON DELETE RESTRICT",
            ),
            (
                "certificates",
                "push_dir",
                "ALTER TABLE certificates ADD COLUMN push_dir TEXT NOT NULL DEFAULT ''",
            ),
            (
                "certificates",
                "post_hook",
                "ALTER TABLE certificates ADD COLUMN post_hook TEXT NOT NULL DEFAULT ''",
            ),
            (
                "acme_orders",
                "options_json",
                "ALTER TABLE acme_orders ADD COLUMN options_json TEXT NOT NULL DEFAULT '{}'",
            ),
            (
                "acme_orders",
                "manual_json",
                "ALTER TABLE acme_orders ADD COLUMN manual_json TEXT NOT NULL DEFAULT ''",
            ),
        ] {
            if !tx
                .prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name=?2")?
                .exists([table, name])?
            {
                tx.execute_batch(statement)?;
            }
        }
        if !tx
            .prepare("SELECT 1 FROM pragma_table_info('certificates') WHERE name='description'")?
            .exists([])?
        {
            tx.execute_batch(
                "ALTER TABLE certificates ADD COLUMN description TEXT NOT NULL DEFAULT ''",
            )?;
        }
    } else {
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    }
    // Additive tables also apply to existing, compatible panel databases.
    tx.execute_batch(include_str!("db/file_shares.sql"))?;
    tx.execute_batch(include_str!("db/extension_presets.sql"))?;
    tx.execute_batch(include_str!("db/schedule_library.sql"))?;
    tx.execute_batch(include_str!("db/terminal_hosts.sql"))?;
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS operations_created ON operation_logs(created_at)",
    )?;
    tx.execute_batch(include_str!("db/compose_templates.sql"))?;
    // Install the default only once. An administrator may rename or delete it.
    if !tx
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='docker_registries'")?
        .exists([])?
    {
        tx.execute_batch(include_str!("db/docker_registries.sql"))?;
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
        let mut conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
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
mod location;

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
                location::lookup(ip)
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
                    location::lookup(ip)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_certificates_keep_their_ids_and_bindings_on_upgrade() -> Result<()> {
        let mut conn = Connection::open_in_memory()?;
        initialize(&mut conn)?;
        conn.execute_batch(
            "ALTER TABLE certificates DROP COLUMN description;
             INSERT INTO certificates(id,name,bound_panel,created_at) VALUES (9,'existing',1,0);",
        )?;
        initialize(&mut conn)?;
        conn.execute(
            "UPDATE certificates SET description='kept' WHERE id=9 AND description=''",
            [],
        )?;
        initialize(&mut conn)?;
        let note: String = conn.query_row(
            "SELECT description FROM certificates WHERE id=9 AND bound_panel=1 AND name='existing'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(note, "kept");
        Ok(())
    }

    #[test]
    fn current_schema_reopens_and_missing_tables_are_not_recreated() -> Result<()> {
        let mut conn = Connection::open_in_memory()?;
        initialize(&mut conn)?;
        initialize(&mut conn)?;
        conn.execute_batch("DROP TABLE terminal_libraries; DROP TABLE schedule_scripts;")?;
        let error = initialize(&mut conn).unwrap_err().to_string();
        assert!(error.contains("terminal_libraries"));
        assert!(error.contains("schedule_scripts"));
        assert!(!conn.prepare(
            "SELECT 1 FROM sqlite_schema WHERE name IN ('terminal_libraries', 'schedule_scripts')"
        )?.exists([])?);
        Ok(())
    }

    #[test]
    fn old_action_constraint_fails_even_when_both_tables_exist() -> Result<()> {
        let mut conn = Connection::open_in_memory()?;
        conn.execute_batch(&SCHEMA.replace(",'shell','log_cleanup','cert_renew'", ""))?;
        conn.pragma_update(None, "application_id", APPLICATION_ID)?;
        let error = initialize(&mut conn).unwrap_err().to_string();
        assert!(error.contains("schedules.action CHECK"));
        Ok(())
    }
}
