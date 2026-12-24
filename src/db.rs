use anyhow::Result;
use rusqlite::{Connection, params};
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate()?;
        Ok(db)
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

    fn migrate(&self) -> Result<()> {
        self.with_conn(|c| {
            c.execute_batch(
                r#"
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'admin',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    mfa_enabled INTEGER NOT NULL DEFAULT 0,
                    mfa_secret TEXT NOT NULL DEFAULT '',
                    mfa_recovery TEXT NOT NULL DEFAULT '',
                    sites_json TEXT NOT NULL DEFAULT '[]',
                    nodes_json TEXT NOT NULL DEFAULT '[]',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    client_ip TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                 CREATE TABLE IF NOT EXISTS app_preferences (
                     package TEXT PRIMARY KEY,
                     home INTEGER NOT NULL DEFAULT 0,
                     position INTEGER NOT NULL DEFAULT 0,
                     ignored_update TEXT NOT NULL DEFAULT ''
                 );

                 CREATE TABLE IF NOT EXISTS app_states (
                     package TEXT PRIMARY KEY,
                     installed INTEGER NOT NULL DEFAULT 0,
                     actual TEXT NOT NULL DEFAULT '',
                     updated_at INTEGER NOT NULL
                 );

                 CREATE TABLE IF NOT EXISTS websites (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    primary_domain TEXT NOT NULL UNIQUE,
                    provider TEXT NOT NULL DEFAULT 'nginx',
                    site_type TEXT NOT NULL DEFAULT 'static',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    remark TEXT NOT NULL DEFAULT '',
                    spec_json TEXT NOT NULL DEFAULT '{}',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                 CREATE TABLE IF NOT EXISTS certificates (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'manual',
                    domains_json TEXT NOT NULL DEFAULT '[]',
                    issuer TEXT NOT NULL DEFAULT '',
                    fingerprint TEXT NOT NULL DEFAULT '',
                    not_before INTEGER NOT NULL DEFAULT 0,
                    not_after INTEGER NOT NULL DEFAULT 0,
                    cert_pem TEXT NOT NULL DEFAULT '',
                    key_pem TEXT NOT NULL DEFAULT '',
                    bound_panel INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                 );

                 CREATE TABLE IF NOT EXISTS website_applications (
                     website_id INTEGER PRIMARY KEY REFERENCES websites(id) ON DELETE CASCADE,
                     status TEXT NOT NULL DEFAULT 'draft',
                     config_path TEXT NOT NULL DEFAULT '',
                     last_error TEXT NOT NULL DEFAULT '',
                     applied_at INTEGER NOT NULL DEFAULT 0,
                     updated_at INTEGER NOT NULL DEFAULT 0
                 );

                CREATE TABLE IF NOT EXISTS tasks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    package TEXT NOT NULL DEFAULT '',
                    action TEXT NOT NULL,
                    target TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'running',
                    output TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    finished_at INTEGER
                );

                CREATE TABLE IF NOT EXISTS schedules (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    expression TEXT NOT NULL,
                    package TEXT NOT NULL DEFAULT '',
                    action TEXT NOT NULL,
                    target TEXT NOT NULL DEFAULT '',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    retain INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS schedule_runs (
                    schedule_id INTEGER NOT NULL,
                    minute INTEGER NOT NULL,
                    task_id INTEGER NOT NULL,
                    PRIMARY KEY(schedule_id, minute)
                );
                CREATE TABLE IF NOT EXISTS backup_artifacts (
                    name TEXT PRIMARY KEY,
                    schedule_id INTEGER NOT NULL,
                    digest TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS artifacts_source ON backup_artifacts(schedule_id,created_at);

                CREATE TABLE IF NOT EXISTS host_nodes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    group_name TEXT NOT NULL DEFAULT '',
                    host TEXT NOT NULL,
                    port INTEGER NOT NULL DEFAULT 22,
                    ssh_user TEXT NOT NULL DEFAULT 'root',
                    endpoint TEXT NOT NULL DEFAULT '',
                    monitor_key TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS alert_rules (
                    metric TEXT PRIMARY KEY,
                    threshold REAL NOT NULL DEFAULT 90.0,
                    enabled INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS alert_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    metric TEXT NOT NULL,
                    value REAL NOT NULL,
                    threshold REAL NOT NULL,
                    raised_at INTEGER NOT NULL,
                    resolved_at INTEGER
                );

                CREATE TABLE IF NOT EXISTS operation_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    resource TEXT NOT NULL,
                    action TEXT NOT NULL,
                    target TEXT NOT NULL DEFAULT '',
                    actor TEXT NOT NULL DEFAULT '',
                    auth_type TEXT NOT NULL DEFAULT 'session',
                    client_ip TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'success',
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS api_tokens (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    scope TEXT NOT NULL DEFAULT 'read',
                    token_hash TEXT NOT NULL UNIQUE,
                    last_used_at INTEGER,
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS mcp_keys (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    member_id INTEGER NOT NULL,
                    token_hash TEXT NOT NULL UNIQUE,
                    tools_json TEXT NOT NULL DEFAULT '[]',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    expires_at INTEGER NOT NULL,
                    last_used_at INTEGER,
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS mcp_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    key_id INTEGER NOT NULL,
                    key_name TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    tool TEXT NOT NULL,
                    status TEXT NOT NULL,
                    client_ip TEXT NOT NULL DEFAULT '',
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS database_profiles (
                    name TEXT PRIMARY KEY,
                    engine TEXT NOT NULL,
                    host TEXT NOT NULL,
                    port INTEGER NOT NULL,
                    username TEXT NOT NULL,
                    password TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );
                "#,
            )?;

            c.execute_batch("CREATE TABLE IF NOT EXISTS pending_mfa(
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                session_hash TEXT NOT NULL,secret TEXT NOT NULL,expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS login_failures(
                ip TEXT NOT NULL,at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS login_failures_time ON login_failures(at);
            DELETE FROM sessions WHERE expires_at <= unixepoch();")?;
            // The old schedules table was a UI-only inventory. Never silently run old entries.
            if c.query_row("SELECT COUNT(*) FROM pragma_table_info('schedules') WHERE name='active_from'", [], |r| r.get::<_,i64>(0))? == 0 {
                let tx=c.unchecked_transaction()?;
                // Pre-migration cookies were stored in cleartext. Do not keep or accept them.
                tx.execute("DELETE FROM sessions",[])?;
                tx.execute_batch("ALTER TABLE schedules ADD COLUMN active_from INTEGER NOT NULL DEFAULT 0;
                    UPDATE schedules SET enabled=0;")?;
                tx.commit()?;
            }
            for metric in ["cpu", "memory", "disk"] {
                c.execute(
                    "INSERT OR IGNORE INTO alert_rules (metric, threshold, enabled) VALUES (?1, 90.0, 0)",
                    params![metric],
                )?;
            }
            Ok(())
        })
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
