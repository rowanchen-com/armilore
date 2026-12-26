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
    Migration {
        version: 3,
        name: "app_states_deployment",
        up: app_states_deployment,
    },
    Migration {
        version: 4,
        name: "app_states_config",
        up: app_states_config,
    },
    Migration {
        version: 5,
        name: "app_installs_multi",
        up: app_installs_multi,
    },
    Migration {
        version: 6,
        name: "panel_login_logs",
        up: panel_login_logs,
    },
    Migration {
        version: 7,
        name: "app_installs_snapshot",
        up: app_installs_snapshot,
    },
    Migration {
        version: 8,
        name: "firewall_rules_and_node_status",
        up: firewall_rules_and_node_status,
    },
    Migration {
        version: 9,
        name: "instances_authoritative",
        up: instances_authoritative,
    },
    Migration {
        version: 10,
        name: "api_token_owner",
        up: api_token_owner,
    },
    Migration {
        version: 11,
        name: "instance_permissions",
        up: instance_permissions,
    },
    Migration {
        version: 12,
        name: "firewall_rule_identity",
        up: firewall_rule_identity,
    },
    Migration {
        version: 13,
        name: "recover_saved_instance_versions",
        up: recover_saved_instance_versions,
    },
    Migration {
        version: 14,
        name: "enterprise_ops_platform",
        up: enterprise_ops_platform,
    },
    Migration {
        version: 15,
        name: "node_agent_token_store",
        up: node_agent_token_store,
    },
    Migration {
        version: 16,
        name: "object_backup_policies",
        up: object_backup_policies,
    },
    Migration {
        version: 17,
        name: "backup_recovery_state",
        up: backup_recovery_state,
    },
    Migration {
        version: 18,
        name: "operations_and_bindings",
        up: operations_and_bindings,
    },
    Migration {
        version: 19,
        name: "site_config_revisions",
        up: site_config_revisions,
    },
    Migration {
        version: 20,
        name: "metric_samples_history",
        up: metric_samples_history,
    },
    Migration {
        version: 21,
        name: "task_activity_indexes",
        up: task_activity_indexes,
    },
];

fn task_activity_indexes(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS tasks_running ON tasks(id) WHERE status='running';
         CREATE INDEX IF NOT EXISTS tasks_completed ON tasks(finished_at DESC, id DESC)
            WHERE status<>'running';",
    )
}

fn metric_samples_history(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS metric_samples (
            ts INTEGER PRIMARY KEY,
            cpu REAL NOT NULL,
            memory REAL NOT NULL,
            load REAL NOT NULL,
            download REAL NOT NULL,
            upload REAL NOT NULL,
            disk_read REAL NOT NULL,
            disk_write REAL NOT NULL
        );",
    )
}

fn site_config_revisions(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE websites ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE websites ADD COLUMN custom_config TEXT NOT NULL DEFAULT '';",
    )
}

fn operations_and_bindings(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE task_checkpoints ADD COLUMN retried_by INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE backup_records ADD COLUMN schedule_id INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE app_installs ADD COLUMN adopted INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE app_installs ADD COLUMN service_unit TEXT NOT NULL DEFAULT '';
         ALTER TABLE app_installs ADD COLUMN binary_path TEXT NOT NULL DEFAULT '';
         ALTER TABLE app_installs ADD COLUMN config_path TEXT NOT NULL DEFAULT '';
         ALTER TABLE host_nodes ADD COLUMN agent_status TEXT NOT NULL DEFAULT 'unknown';
         ALTER TABLE host_nodes ADD COLUMN agent_latency_ms INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE host_nodes ADD COLUMN ssh_status TEXT NOT NULL DEFAULT 'unknown';
         ALTER TABLE host_nodes ADD COLUMN ssh_latency_ms INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE host_nodes ADD COLUMN ssh_last_seen INTEGER NOT NULL DEFAULT 0;
         UPDATE host_nodes SET status='unknown',latency_ms=0,last_seen_at=0;
         UPDATE task_checkpoints SET recoverable=0;",
    )
}

fn backup_recovery_state(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE backup_records ADD COLUMN restore_state TEXT NOT NULL DEFAULT '';
         ALTER TABLE backup_records ADD COLUMN restore_error TEXT NOT NULL DEFAULT '';
         ALTER TABLE backup_records ADD COLUMN restore_time INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE backup_records ADD COLUMN safety_id INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE backup_records ADD COLUMN database_name TEXT NOT NULL DEFAULT '';
         ALTER TABLE schedules ADD COLUMN database_name TEXT NOT NULL DEFAULT '';",
    )
}

fn object_backup_policies(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE schedules ADD COLUMN storage_id INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE schedules ADD COLUMN backup_scope TEXT NOT NULL DEFAULT '';
         ALTER TABLE backup_records ADD COLUMN source_ref TEXT NOT NULL DEFAULT '';
         ALTER TABLE firewall_forwards ADD COLUMN marker TEXT NOT NULL DEFAULT '';
         ALTER TABLE firewall_forwards ADD COLUMN zone TEXT NOT NULL DEFAULT '';
         ALTER TABLE firewall_ip_rules ADD COLUMN marker TEXT NOT NULL DEFAULT '';
         ALTER TABLE firewall_ip_rules ADD COLUMN zone TEXT NOT NULL DEFAULT '';",
    )
}

fn node_agent_token_store(conn: &Connection) -> rusqlite::Result<()> {
    let present: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('node_agent_tokens') WHERE name='token_plain'",
        [],
        |r| r.get(0),
    )?;
    if present == 0 {
        conn.execute(
            "ALTER TABLE node_agent_tokens ADD COLUMN token_plain TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    Ok(())
}

fn enterprise_ops_platform(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS acme_accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'letsencrypt',
            directory_url TEXT NOT NULL,
            key_pem TEXT NOT NULL,
            account_url TEXT NOT NULL DEFAULT '',
            eab_kid TEXT NOT NULL DEFAULT '',
            eab_hmac TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS acme_dns_providers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            provider TEXT NOT NULL,
            credentials_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS acme_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            certificate_id INTEGER NOT NULL DEFAULT 0,
            account_id INTEGER NOT NULL,
            dns_provider_id INTEGER NOT NULL DEFAULT 0,
            domains_json TEXT NOT NULL DEFAULT '[]',
            challenge_type TEXT NOT NULL DEFAULT 'http01',
            auto_renew INTEGER NOT NULL DEFAULT 1,
            renew_before_days INTEGER NOT NULL DEFAULT 30,
            status TEXT NOT NULL DEFAULT 'pending',
            last_error TEXT NOT NULL DEFAULT '',
            last_attempt_at INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS backup_targets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL,
            endpoint TEXT NOT NULL DEFAULT '',
            bucket TEXT NOT NULL DEFAULT '',
            region TEXT NOT NULL DEFAULT '',
            prefix TEXT NOT NULL DEFAULT '',
            username TEXT NOT NULL DEFAULT '',
            secret TEXT NOT NULL DEFAULT '',
            extra_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS backup_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            scope TEXT NOT NULL,
            target_name TEXT NOT NULL,
            storage_id INTEGER NOT NULL DEFAULT 0,
            filename TEXT NOT NULL,
            remote_path TEXT NOT NULL DEFAULT '',
            size INTEGER NOT NULL DEFAULT 0,
            sha256 TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'success',
            error TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_backup_records_created ON backup_records(created_at DESC);
        CREATE TABLE IF NOT EXISTS file_favorites (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            label TEXT NOT NULL,
            path TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS firewall_forwards (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            protocol TEXT NOT NULL DEFAULT 'tcp',
            src_port INTEGER NOT NULL,
            target_ip TEXT NOT NULL,
            target_port INTEGER NOT NULL,
            comment TEXT NOT NULL DEFAULT '',
            backend TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS firewall_ip_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            address TEXT NOT NULL,
            action TEXT NOT NULL DEFAULT 'deny',
            comment TEXT NOT NULL DEFAULT '',
            backend TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS node_agent_tokens (
            node_id INTEGER PRIMARY KEY,
            token_hash TEXT NOT NULL,
            ca_pem TEXT NOT NULL,
            client_cert_pem TEXT NOT NULL,
            client_key_pem TEXT NOT NULL,
            server_cert_pem TEXT NOT NULL DEFAULT '',
            server_key_pem TEXT NOT NULL DEFAULT '',
            agent_version TEXT NOT NULL DEFAULT '',
            os_info TEXT NOT NULL DEFAULT '',
            last_heartbeat_at INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS task_checkpoints (
            task_id INTEGER PRIMARY KEY,
            payload_json TEXT NOT NULL DEFAULT '{}',
            retry_count INTEGER NOT NULL DEFAULT 0,
            max_retries INTEGER NOT NULL DEFAULT 3,
            recoverable INTEGER NOT NULL DEFAULT 0,
            snapshot_dir TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );",
    )
}

// Legacy rows may have a version in the original installation parameters only.
// An image tag, a package revision and a Compose release are distinct values.
fn recover_saved_instance_versions(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "WITH recorded AS (
           SELECT id, json_extract(CASE WHEN json_valid(params_json) THEN params_json ELSE '{}' END, '$.version') AS saved
           FROM app_installs WHERE version=''
         )
         UPDATE app_installs AS i SET version=r.saved
         FROM recorded AS r WHERE i.id=r.id AND i.version='' AND typeof(r.saved)='text'
           AND length(r.saved) BETWEEN 1 AND 64 AND instr(r.saved, '..')=0
           AND instr(r.saved,char(0))=0 AND r.saved NOT GLOB '*[^A-Za-z0-9._-]*';"
    )
}

/// Legacy rows were not tied to any host firewall. Keep these as unverified records.
fn firewall_rule_identity(conn: &Connection) -> rusqlite::Result<()> {
    for key in ["backend", "marker", "zone"] {
        let present: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('firewall_rules') WHERE name=?1)",
            [key],
            |r| r.get(0),
        )?;
        if !present {
            conn.execute(
                &format!("ALTER TABLE firewall_rules ADD COLUMN {key} TEXT NOT NULL DEFAULT ''"),
                [],
            )?;
        }
    }
    Ok(())
}

/// Only upgrade a private staging copy. A future or unrelated schema cannot replace
/// a live panel, even if its highest migration number happens to match.
pub(crate) fn stage_for_restore(staged: &mut Connection, live: &Connection) -> Result<()> {
    fn history(conn: &Connection) -> Result<Vec<(i64, String)>> {
        let mut stmt =
            conn.prepare("SELECT version,name FROM schema_migrations ORDER BY version")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
    let expected: Vec<_> = MIGRATIONS
        .iter()
        .map(|m| (m.version, m.name.to_owned()))
        .collect();
    let original = history(staged)?;
    anyhow::ensure!(
        !original.is_empty() && expected.starts_with(&original),
        "unknown or newer snapshot schema"
    );
    anyhow::ensure!(
        history(live)? == expected,
        "start this panel version once before restoring"
    );
    staged.pragma_update(None, "foreign_keys", "ON")?;
    run(staged)?;
    anyhow::ensure!(
        history(staged)? == expected,
        "incomplete snapshot migration"
    );
    Ok(())
}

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
                    jiff::Timestamp::now().as_second()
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

/// Adds `app_states.deployment` so packages installed under an alternative deployment
/// (such as system Nginx/PHP) remember their active manifest variant.
fn app_states_deployment(conn: &Connection) -> rusqlite::Result<()> {
    let present: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('app_states') WHERE name='deployment'",
        [],
        |r| r.get(0),
    )?;
    if present == 0 {
        conn.execute(
            "ALTER TABLE app_states ADD COLUMN deployment TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    Ok(())
}

/// Adds persistent installation metadata, saved parameters, container advanced settings,
/// custom compose YAML, WebUI URL, service status and install timestamp to `app_states`.
fn app_states_config(conn: &Connection) -> rusqlite::Result<()> {
    let columns = [
        ("instance_name", "TEXT NOT NULL DEFAULT ''"),
        ("params_json", "TEXT NOT NULL DEFAULT '{}'"),
        ("advanced_json", "TEXT NOT NULL DEFAULT '{}'"),
        ("compose_yaml", "TEXT NOT NULL DEFAULT ''"),
        ("web_ui", "TEXT NOT NULL DEFAULT ''"),
        ("service_status", "TEXT NOT NULL DEFAULT ''"),
        ("installed_at", "INTEGER NOT NULL DEFAULT 0"),
    ];
    for (name, typedef) in columns {
        let present: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('app_states') WHERE name = ?1",
            [name],
            |r| r.get(0),
        )?;
        if present == 0 {
            conn.execute(
                &format!("ALTER TABLE app_states ADD COLUMN {name} {typedef}"),
                [],
            )?;
        }
    }
    Ok(())
}

/// Adds `app_installs` table for 1Panel-style multi-instance container apps and
/// multi-version native runtimes, migrating any existing `app_states` rows seamlessly.
fn app_installs_multi(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_installs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            package TEXT NOT NULL,
            name TEXT NOT NULL UNIQUE,
            deployment TEXT NOT NULL DEFAULT '',
            version TEXT NOT NULL DEFAULT '',
            params_json TEXT NOT NULL DEFAULT '{}',
            advanced_json TEXT NOT NULL DEFAULT '{}',
            compose_yaml TEXT NOT NULL DEFAULT '',
            web_ui TEXT NOT NULL DEFAULT '',
            service_status TEXT NOT NULL DEFAULT 'running',
            home INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            installed_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_app_installs_pkg ON app_installs(package);",
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO app_installs (
            package, name, deployment, version, params_json, advanced_json,
            compose_yaml, web_ui, service_status, home, sort_order, installed_at, updated_at
        )
        SELECT
            s.package,
            CASE WHEN s.instance_name != '' THEN s.instance_name ELSE s.package END,
            s.deployment,
            s.actual,
            s.params_json,
            s.advanced_json,
            s.compose_yaml,
            s.web_ui,
            CASE WHEN s.service_status != '' THEN s.service_status ELSE 'running' END,
            COALESCE(p.home, 0),
            COALESCE(p.position, 0),
            s.installed_at,
            s.updated_at
        FROM app_states s
        LEFT JOIN app_preferences p ON p.package = s.package
        WHERE s.installed = 1",
        [],
    )?;
    Ok(())
}

/// Adds `panel_login_logs` for persistent panel sign-in auditing (IP, location, UA, status).
fn panel_login_logs(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS panel_login_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL DEFAULT '',
            client_ip TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '',
            user_agent TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'success',
            reason TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_panel_login_logs_created ON panel_login_logs(created_at DESC);
        INSERT INTO panel_login_logs (username, client_ip, location, user_agent, status, reason, created_at)
        SELECT target, client_ip, '', '', status, '', created_at
        FROM operation_logs
        WHERE resource = 'auth' AND action = 'login';",
    )
}

/// Persists an offline-resilient metadata snapshot on each `app_installs` row so installed
/// apps remain 100% manageable even if the app store catalog is offline or removed.
fn app_installs_snapshot(conn: &Connection) -> rusqlite::Result<()> {
    for (name, typedef) in [
        ("app_name", "TEXT NOT NULL DEFAULT ''"),
        ("app_group", "TEXT NOT NULL DEFAULT ''"),
        ("app_kind", "TEXT NOT NULL DEFAULT ''"),
        ("description_json", "TEXT NOT NULL DEFAULT '{}'"),
        ("actions_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("mounts_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("install_dir", "TEXT NOT NULL DEFAULT ''"),
        ("deep_manage", "INTEGER NOT NULL DEFAULT 0"),
        ("has_logo", "INTEGER NOT NULL DEFAULT 0"),
        ("last_probed_at", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        let present: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('app_installs') WHERE name = ?1",
            [name],
            |r| r.get(0),
        )?;
        if present == 0 {
            conn.execute(
                &format!("ALTER TABLE app_installs ADD COLUMN {name} {typedef}"),
                [],
            )?;
        }
    }
    Ok(())
}

/// Adds managed `firewall_rules` storage and live reachability metadata on `host_nodes`.
fn firewall_rules_and_node_status(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS firewall_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            port TEXT NOT NULL,
            protocol TEXT NOT NULL DEFAULT 'tcp',
            action TEXT NOT NULL DEFAULT 'allow',
            source TEXT NOT NULL DEFAULT '0.0.0.0/0',
            comment TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL
        );",
    )?;
    for (name, typedef) in [
        ("status", "TEXT NOT NULL DEFAULT 'unknown'"),
        ("latency_ms", "INTEGER NOT NULL DEFAULT 0"),
        ("last_seen_at", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        let present: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('host_nodes') WHERE name = ?1",
            [name],
            |r| r.get(0),
        )?;
        if present == 0 {
            conn.execute(
                &format!("ALTER TABLE host_nodes ADD COLUMN {name} {typedef}"),
                [],
            )?;
        }
    }
    Ok(())
}

/// Operators receive explicit grants per installation. An uninstall removes the grants
/// even if the same application is installed again under its previous name.
fn instance_permissions(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_grants(
            member_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            install_id INTEGER NOT NULL REFERENCES app_installs(id) ON DELETE CASCADE,
            PRIMARY KEY(member_id,install_id)
         );
         CREATE TABLE IF NOT EXISTS task_owners(
            task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            member_id INTEGER NOT NULL,
            install_id INTEGER NOT NULL,
            FOREIGN KEY(member_id,install_id) REFERENCES app_grants(member_id,install_id) ON DELETE CASCADE
         );"
    )
}

/// Pre-existing API tokens have no recorded creator. Keep them visibly unassigned.
fn api_token_owner(conn: &Connection) -> rusqlite::Result<()> {
    let present: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('api_tokens') WHERE name='member_id')",
        [],
        |r| r.get(0),
    )?;
    if !present {
        conn.execute_batch("ALTER TABLE api_tokens ADD COLUMN member_id INTEGER REFERENCES users(id) ON DELETE CASCADE;")?;
    }
    conn.execute_batch(
        "UPDATE mcp_keys SET enabled=0 WHERE NOT EXISTS (
        SELECT 1 FROM users WHERE users.id=mcp_keys.member_id AND role='admin' AND enabled=1
    );",
    )
}

/// A pre-v9 client could install a package through /tasks/run and only populate app_states.
/// Fill missing packages once. Never replace a newer app_installs row or resurrect a sibling.
fn instances_authoritative(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "INSERT OR IGNORE INTO app_installs
         (package,name,deployment,version,params_json,advanced_json,compose_yaml,web_ui,
          service_status,home,sort_order,installed_at,updated_at)
         SELECT s.package,COALESCE(NULLIF(s.instance_name,''),s.package),s.deployment,s.actual,
                s.params_json,s.advanced_json,s.compose_yaml,s.web_ui,'unknown',
                COALESCE(p.home,0),COALESCE(p.position,0),s.installed_at,s.updated_at
         FROM app_states s LEFT JOIN app_preferences p ON p.package=s.package
         WHERE s.installed=1 AND NOT EXISTS
           (SELECT 1 FROM app_installs i WHERE i.package=s.package);
         UPDATE app_installs SET service_status='unknown',last_probed_at=0;
         DELETE FROM settings WHERE key='catalog_index_cache';",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLES: [&str; 39] = [
        "acme_accounts",
        "acme_dns_providers",
        "acme_orders",
        "alert_events",
        "alert_rules",
        "api_tokens",
        "app_grants",
        "app_installs",
        "app_preferences",
        "app_states",
        "backup_artifacts",
        "backup_records",
        "backup_targets",
        "certificates",
        "database_profiles",
        "file_favorites",
        "firewall_forwards",
        "firewall_ip_rules",
        "firewall_rules",
        "host_nodes",
        "login_failures",
        "mcp_keys",
        "mcp_logs",
        "metric_samples",
        "node_agent_tokens",
        "operation_logs",
        "panel_login_logs",
        "pending_mfa",
        "schedule_runs",
        "schedules",
        "schema_migrations",
        "sessions",
        "settings",
        "task_checkpoints",
        "task_owners",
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
            [
                "artifacts_source",
                "idx_app_installs_pkg",
                "idx_backup_records_created",
                "idx_panel_login_logs_created",
                "login_failures_time",
                "tasks_completed",
                "tasks_running",
            ]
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

        run(&mut conn).unwrap();

        assert_eq!(versions(&conn), all_versions());
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM pragma_table_info('app_states') WHERE name = 'deployment'"
            ),
            1
        );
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
