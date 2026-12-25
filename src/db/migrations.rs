//! Versioned schema migrations.
//!
//! [`MIGRATIONS`] is an ordered, append-only list. [`run`] applies every migration whose
//! version is not yet recorded in `schema_migrations`. Each one runs in its own immediate
//! transaction that also records the version, so a migration is applied completely or not
//! at all, and two processes opening the database at the same time cannot both apply it.
//!
//! Migrations 1 and 2 reproduce the schema that existed before versioning. They must stay
//! idempotent: a database created before versioning already has some or all of that schema
//! but no `schema_migrations` rows, so both migrations run against it once.
//!
//! To change the schema:
//! 1. Append a [`Migration`] with the next version number and a short snake_case name.
//! 2. Write its `up` function as plain SQL (`ALTER TABLE ... ADD COLUMN`, `CREATE INDEX`, data
//!    fixes). It runs once per database, inside the transaction, so it must not commit or
//!    change `PRAGMA journal_mode`.
//! 3. Never edit, renumber or remove a migration that has shipped. Fix mistakes with a new one.
//! 4. Add a test when the migration rewrites existing data.

use anyhow::Result;
use rusqlite::{Connection, TransactionBehavior, params};

struct Migration {
    version: i64,
    name: &'static str,
    up: fn(&Connection) -> rusqlite::Result<()>,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_schema",
        up: initial_schema,
    },
    Migration {
        version: 2,
        name: "schedules_active_from",
        up: schedules_active_from,
    },
];

/// Applies every pending migration in order.
pub fn run(conn: &mut Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at INTEGER NOT NULL
        );",
    )?;
    let applied = applied_versions(conn)?;
    for migration in MIGRATIONS.iter().filter(|m| !applied.contains(&m.version)) {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Another process may have applied it between the read above and this lock.
        let done: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
            [migration.version],
            |r| r.get(0),
        )?;
        if !done {
            (migration.up)(&tx)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
                params![
                    migration.version,
                    migration.name,
                    chrono::Utc::now().timestamp()
                ],
            )?;
        }
        tx.commit()?;
    }
    Ok(())
}

fn applied_versions(conn: &Connection) -> rusqlite::Result<Vec<i64>> {
    let mut stmt = conn.prepare("SELECT version FROM schema_migrations")?;
    let versions = stmt.query_map([], |r| r.get(0))?;
    versions.collect()
}

/// Every table and index of the pre-versioning schema. `IF NOT EXISTS` makes it a no-op on
/// databases created by those releases.
fn initial_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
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
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pending_mfa(
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                session_hash TEXT NOT NULL,secret TEXT NOT NULL,expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS login_failures(
                ip TEXT NOT NULL,at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS login_failures_time ON login_failures(at);",
    )
}

/// Adds `schedules.active_from`, unless an earlier release already did.
///
/// Before this column the schedules table was a UI-only inventory, so old entries are
/// disabled instead of being run. Sessions of that era stored the cookie in cleartext, so
/// they are revoked.
fn schedules_active_from(conn: &Connection) -> rusqlite::Result<()> {
    let present: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('schedules') WHERE name='active_from'",
        [],
        |r| r.get(0),
    )?;
    if present == 0 {
        conn.execute("DELETE FROM sessions", [])?;
        conn.execute_batch(
            "ALTER TABLE schedules ADD COLUMN active_from INTEGER NOT NULL DEFAULT 0;
                    UPDATE schedules SET enabled=0;",
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLES: [&str; 23] = [
        "alert_events",
        "alert_rules",
        "api_tokens",
        "app_preferences",
        "app_states",
        "backup_artifacts",
        "certificates",
        "database_profiles",
        "host_nodes",
        "login_failures",
        "mcp_keys",
        "mcp_logs",
        "operation_logs",
        "pending_mfa",
        "schedule_runs",
        "schedules",
        "schema_migrations",
        "sessions",
        "settings",
        "tasks",
        "users",
        "website_applications",
        "websites",
    ];

    fn names(conn: &Connection, kind: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_master
                 WHERE type = ?1 AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .unwrap();
        stmt.query_map([kind], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn schema(conn: &Connection) -> Vec<(String, String, Option<String>)> {
        let mut stmt = conn
            .prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn recorded(conn: &Connection) -> Vec<(i64, String, i64)> {
        let mut stmt = conn
            .prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn versions(conn: &Connection) -> Vec<(i64, String)> {
        recorded(conn)
            .into_iter()
            .map(|(version, name, _)| (version, name))
            .collect()
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn all_versions() -> Vec<(i64, String)> {
        MIGRATIONS
            .iter()
            .map(|m| (m.version, m.name.to_string()))
            .collect()
    }

    /// A user, an unexpired session and an enabled schedule, as a running panel would have.
    fn seed(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO users (username, password_hash, created_at, updated_at)
                 VALUES ('admin', 'hash', 0, 0);
             INSERT INTO sessions (token, user_id, expires_at, created_at)
                 VALUES ('digest', 1, 4102444800, 0);
             INSERT INTO schedules (name, expression, action, enabled, created_at)
                 VALUES ('nightly', '0 3 * * *', 'backup', 1, 0);",
        )
        .unwrap();
    }

    #[test]
    fn versions_are_ascending_and_unique() {
        assert!(MIGRATIONS.windows(2).all(|w| w[0].version < w[1].version));
        assert_eq!(MIGRATIONS.first().map(|m| m.version), Some(1));
    }

    #[test]
    fn fresh_database_gets_the_full_schema() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn).unwrap();

        assert_eq!(names(&conn, "table"), TABLES);
        assert_eq!(
            names(&conn, "index"),
            ["artifacts_source", "login_failures_time"]
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM pragma_table_info('schedules') WHERE name = 'active_from'"
            ),
            1
        );
        assert_eq!(versions(&conn), all_versions());
    }

    #[test]
    fn running_again_changes_nothing() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn).unwrap();
        seed(&conn);
        let schema_before = schema(&conn);
        let recorded_before = recorded(&conn);

        run(&mut conn).unwrap();

        assert_eq!(schema(&conn), schema_before);
        assert_eq!(recorded(&conn), recorded_before);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sessions"), 1);
        assert_eq!(
            count(&conn, "SELECT COUNT(*) FROM schedules WHERE enabled = 1"),
            1
        );
    }

    #[test]
    fn unversioned_database_with_current_schema_keeps_its_data() {
        // A database written by the last release before versioning, like `.armilore-dev`.
        let mut conn = Connection::open_in_memory().unwrap();
        initial_schema(&conn).unwrap();
        schedules_active_from(&conn).unwrap();
        seed(&conn);
        let schema_before = schema(&conn);

        run(&mut conn).unwrap();

        let mut expected = schema_before;
        expected.retain(|(_, name, _)| name != "schema_migrations");
        let mut actual = schema(&conn);
        actual.retain(|(_, name, _)| name != "schema_migrations");
        assert_eq!(actual, expected);
        assert_eq!(versions(&conn), all_versions());
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sessions"), 1);
        assert_eq!(
            count(&conn, "SELECT COUNT(*) FROM schedules WHERE enabled = 1"),
            1
        );
    }

    #[test]
    fn database_without_active_from_is_upgraded() {
        // A database from before `schedules.active_from` existed.
        let mut conn = Connection::open_in_memory().unwrap();
        initial_schema(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO users (username, password_hash, created_at, updated_at)
                 VALUES ('admin', 'hash', 0, 0);
             INSERT INTO sessions (token, user_id, expires_at, created_at)
                 VALUES ('cleartext', 1, 4102444800, 0);
             INSERT INTO schedules (name, expression, action, enabled, created_at)
                 VALUES ('nightly', '0 3 * * *', 'backup', 1, 0);",
        )
        .unwrap();

        run(&mut conn).unwrap();

        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM pragma_table_info('schedules') WHERE name = 'active_from'"
            ),
            1
        );
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sessions"), 0);
        assert_eq!(
            count(&conn, "SELECT COUNT(*) FROM schedules WHERE enabled = 1"),
            0
        );
        assert_eq!(versions(&conn), all_versions());
    }
}
