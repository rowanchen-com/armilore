//! Offline SQLite restore. The running panel holds the same exclusive data-root lock.
use crate::{backups::snapshots, cli::resolve_root, config::Layout, db::Database};
use anyhow::{Context, Result, ensure};
use rusqlite::{
    Connection, OpenFlags,
    backup::{Backup, StepResult},
    params,
};
use std::{fs, path::PathBuf};

struct Stage(PathBuf);
impl Drop for Stage {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut name = self.0.as_os_str().to_owned();
            name.push(suffix);
            let _ = fs::remove_file(name);
        }
    }
}

fn check(conn: &Connection) -> Result<()> {
    let integrity: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    ensure!(integrity == "ok", "snapshot integrity check failed");
    ensure!(
        !conn.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "broken foreign keys"
    );
    let admin: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE enabled=1 AND role='admin')",
        [],
        |r| r.get(0),
    )?;
    ensure!(admin, "snapshot has no enabled administrator");
    Ok(())
}

fn retain_current_agents(
    live: &Connection,
    tx: &rusqlite::Transaction<'_>,
    layout: &Layout,
) -> Result<usize> {
    let mut stmt = live.prepare(
        "SELECT n.id,n.name,n.host,n.agent_endpoint,n.created_at,a.token_hash,a.sealed_token,
            a.ca_pem,a.client_cert_pem,a.sealed_client_key,a.server_cert_pem,a.created_at
        FROM host_nodes n JOIN node_agent_tokens a ON n.id=a.node_id
        WHERE a.sealed_token<>'' AND a.server_cert_pem<>'' AND n.agent_endpoint<>''",
    )?;
    let mut rows = stmt.query([])?;
    let mut kept = 0;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let same: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_nodes
             WHERE id=?1 AND name=?2 AND host=?3 AND agent_endpoint=?4 AND created_at=?5)",
            params![
                id,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ],
            |r| r.get(0),
        )?;
        if !same {
            continue;
        }
        let hash: String = row.get(5)?;
        let token: String = row.get(6)?;
        let client: String = row.get(8)?;
        let key: String = row.get(9)?;
        crate::agent::verify_current_binding(layout, id, &token, &hash, &key, &client)
            .with_context(|| {
                format!(
                    "cannot keep node #{id}; restore without --keep-agents to clear all enrollments"
                )
            })?;
        kept+=tx.execute(
            "INSERT INTO node_agent_tokens(node_id,token_hash,sealed_token,ca_pem,client_cert_pem,sealed_client_key,server_cert_pem,created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id,hash,token,row.get::<_,String>(7)?,client,key,row.get::<_,String>(10)?,row.get::<_,i64>(11)?])?;
    }
    Ok(kept)
}

/// Restore the live object ledger together with its current storage endpoints.
/// Reusing a storage id from an older snapshot could send operations to another account.
fn keep_backup_inventory(live: &Connection, staged: &rusqlite::Transaction<'_>) -> Result<()> {
    // The offline lock is held and both databases use the panel format.
    // Do not attach a writable live file to the staged connection.
    staged.execute_batch(
        "CREATE TEMP TABLE snapshot_archives AS
             SELECT id,filename,sha256 FROM backup_records;
         CREATE UNIQUE INDEX temp.snapshot_archive_id ON snapshot_archives(id);
         CREATE TEMP TABLE snapshot_backup_links AS
             SELECT task_id,record_id FROM backup_task_records;
         DELETE FROM backup_task_records;
         DELETE FROM manual_backup_sets;
         DELETE FROM backup_records;
         CREATE TEMP TABLE old_mirrors AS SELECT m.schedule_id,m.target_id,t.name,t.kind,t.endpoint,t.bucket,t.prefix,t.username,t.extra_json FROM schedule_mirrors m JOIN backup_targets t ON m.target_id=t.id;
         DELETE FROM schedule_mirrors;
         DELETE FROM backup_targets;
         UPDATE task_checkpoints SET recoverable=0;",
    )?;
    for table in ["backup_targets", "backup_records"] {
        // Task and schedule IDs belong to the live timeline, not the restored one.
        // Omit them before insertion so a coincident ID can never point to a different job.
        let cols: Vec<String> = live
            .prepare(&format!("SELECT * FROM {table} LIMIT 0"))?
            .column_names()
            .filter(|name| !matches!(*name, "remote_check_task" | "schedule_id"))
            .map(str::to_owned)
            .collect();
        ensure!(
            cols.iter()
                .all(|s| s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')),
            "unexpected column"
        );
        let slots = vec!["?"; cols.len()].join(",");
        let count = cols.len();
        let columns = cols.join(",");
        let mut select = live.prepare(&format!("SELECT {columns} FROM {table} ORDER BY id"))?;
        let mut insert =
            staged.prepare(&format!("INSERT INTO {table} ({columns}) VALUES ({slots})"))?;
        let mut rows = select.query([])?;
        while let Some(row) = rows.next()? {
            let values = (0..count)
                .map(|i| row.get::<_, rusqlite::types::Value>(i))
                .collect::<rusqlite::Result<Vec<_>>>()?;
            insert.execute(rusqlite::params_from_iter(values))?;
        }
    }
    // A snapshot and the live server can have reused an ID for different files.
    staged.execute_batch("INSERT INTO schedule_mirrors(schedule_id,target_id)
        SELECT m.schedule_id,m.target_id FROM old_mirrors m JOIN backup_targets t
        ON m.target_id=t.id AND m.name=t.name AND m.kind=t.kind AND m.endpoint=t.endpoint AND m.bucket=t.bucket
        AND m.prefix=t.prefix AND m.username=t.username AND m.extra_json=t.extra_json;
        DROP TABLE temp.old_mirrors;")?;
    let mut mirrors = live.prepare("SELECT record_id,target_id,remote FROM backup_mirrors")?;
    let mut rows = mirrors.query([])?;
    while let Some(row) = rows.next()? {
        staged.execute(
            "INSERT INTO backup_mirrors(record_id,target_id,remote) VALUES(?1,?2,?3)",
            params![
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?
            ],
        )?;
    }
    // Only restore task links whose original archive is still in the current ledger.
    staged.execute_batch(
        "DELETE FROM snapshot_archives AS original WHERE NOT EXISTS (
            SELECT 1 FROM backup_records r WHERE r.id=original.id
              AND r.filename=original.filename AND r.sha256=original.sha256);
         INSERT INTO backup_task_records(task_id,record_id)
            SELECT l.task_id,l.record_id FROM snapshot_backup_links l
            JOIN snapshot_archives a ON a.id=l.record_id;
         UPDATE schedule_backup_results SET record_id=NULL
            WHERE record_id IS NOT NULL AND record_id NOT IN (SELECT id FROM snapshot_archives);
         DROP TABLE temp.snapshot_backup_links;
         DROP TABLE temp.snapshot_archives;",
    )?;
    // The live inventory can contain sites created after the restored snapshot.
    // Do not let SQLite reuse their identities for newly created sites.
    staged.execute_batch(
        "INSERT INTO sqlite_sequence(name, seq)
           SELECT 'websites', 0 WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='websites');
         UPDATE sqlite_sequence SET seq=MAX(seq,(SELECT COALESCE(MAX(website_id),0) FROM backup_records))
           WHERE name='websites';
         INSERT INTO sqlite_sequence(name, seq)
           SELECT 'app_installs', 0 WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='app_installs');
         UPDATE sqlite_sequence SET seq=MAX(seq,(SELECT COALESCE(MAX(install_id),0) FROM backup_records))
           WHERE name='app_installs';",
    )?;
    staged.execute_batch("UPDATE host_nodes SET agent_status='unknown',ssh_status='unknown',ssh_last_seen=0,ssh_latency_ms=0,agent_latency_ms=0;")?;
    Ok(())
}

pub(crate) fn worker(
    root: PathBuf,
    name: String,
    sha: String,
    keep: bool,
    confirm: bool,
) -> Result<()> {
    use std::process::Command;
    ensure!(
        confirm
            && snapshots::valid_name(&name)
            && sha.len() == 64
            && sha.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid restore request"
    );
    std::thread::sleep(std::time::Duration::from_secs(3));
    let service = |action: &str| {
        Command::new("systemctl")
            .args([action, "armilore.service"])
            .status()
    };
    ensure!(service("stop")?.success(), "could not stop panel");
    let result = restore_with_bindings(Some(root), name, sha, true, keep);
    ensure!(
        service("start")?.success(),
        "could not restart panel; inspect the service journal"
    );
    result
}

pub fn restore(root: Option<PathBuf>, name: String, sha: String, confirm: bool) -> Result<()> {
    restore_with_bindings(root, name, sha, confirm, false)
}

pub fn restore_with_bindings(
    root: Option<PathBuf>,
    name: String,
    sha: String,
    confirm: bool,
    keep_agents: bool,
) -> Result<()> {
    ensure!(
        confirm,
        "--confirm required: panel users and settings revert to the snapshot; API and MCP keys are revoked and schedules paused"
    );
    ensure!(snapshots::valid_name(&name), "invalid backup name");
    let layout = Layout::new(std::path::absolute(resolve_root(root))?);
    ensure!(
        layout.db_path().symlink_metadata()?.is_file(),
        "expected an existing panel database"
    );
    let _guard = layout.lock_service()?;
    let origin = layout.backup_dir.join(&name);
    ensure!(
        layout.backup_dir.symlink_metadata()?.is_dir() && origin.symlink_metadata()?.is_file(),
        "invalid backup path"
    );
    let mut live = Connection::open_with_flags(
        layout.db_path(),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    crate::db::require_panel_database(&live)?;
    let switching: bool = live.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key='firewall_pending_toggle')",
        [],
        |r| r.get(0),
    )?;
    ensure!(
        !switching,
        "pending firewall switch: restart the panel and confirm or revert it before restoring"
    );
    let pending: bool = live.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key IN ('project_backup_resume','compose_backup_resume'))",
        [],
        |r| r.get(0),
    )?;
    ensure!(
        !pending,
        "restart the panel to resolve the interrupted container backup before restoring"
    );
    let expected: String = live
        .query_row(
            "SELECT digest FROM backup_artifacts WHERE name=?1",
            [&name],
            |r| r.get(0),
        )
        .context("snapshot has no registered checksum")?;
    ensure!(
        sha == expected,
        "provided checksum does not match the registered digest"
    );
    let temp = layout
        .data_dir
        .join(format!(".restore-{}", uuid::Uuid::new_v4()));
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut output = opts.open(&temp)?;
    let stage = Stage(temp);
    use std::os::unix::fs::OpenOptionsExt;
    std::io::copy(
        &mut fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&origin)?,
        &mut output,
    )?;
    output.sync_all()?;
    drop(output);
    ensure!(
        snapshots::digest(&stage.0)? == expected,
        "backup checksum mismatch"
    );
    let mut staged = Connection::open_with_flags(
        &stage.0,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    staged.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;",
    )?;
    crate::db::require_panel_database(&staged)?;
    check(&staged)?;
    let files = super::panel_files::extract(&layout, &staged)?;
    staged.execute_batch("DROP TABLE IF EXISTS panel_snapshot_files;")?;
    staged.execute_batch(include_str!("../db/schedule_library.sql"))?;

    let store = Database::open(&layout.db_path())?;
    let safety = snapshots::snapshot(&layout, &store, 0, 0)?;
    let safety_digest = snapshots::digest(&layout.backup_dir.join(&safety))?;
    println!("Pre-restore snapshot {safety}  SHA-256 {safety_digest}");
    drop(store);
    let mut kept = 0;
    // Retain the live backup index so even the newly created safety copy stays recoverable.
    {
        let tx = staged.transaction()?;
        tx.execute_batch(
            "DELETE FROM sessions; DELETE FROM pending_mfa; DELETE FROM api_tokens;
            UPDATE mcp_keys SET enabled=0; UPDATE schedules SET enabled=0;
            UPDATE alert_rules SET enabled=0,revision=revision+1,silence_until=0,silence_by='',silence_note=''
              WHERE id IN (SELECT rule_id FROM alert_subscriptions);
            UPDATE alert_events SET resume_pending=0,reason='restored',resolved_at=max(raised_at,unixepoch())
              WHERE resolved_at IS NULL;
            UPDATE schedule_runs SET notifiable=0;
            UPDATE schedule_notices SET streak=0;
            UPDATE notification_deliveries SET state='retired',detail='restore',updated_at=unixepoch()
              WHERE state IN ('queued','sending','failed');
            DELETE FROM app_grants;
            DELETE FROM settings WHERE key IN ('catalog_index_cache','firewall_pending_toggle','project_backup_resume','compose_backup_resume','alert_retention_days');
             DELETE FROM node_agent_tokens;
             UPDATE host_nodes SET status='unknown',latency_ms=0,last_seen_at=0;
            UPDATE app_installs SET service_status='unknown',last_probed_at=0;
            DELETE FROM backup_artifacts;",
        )?;
        keep_backup_inventory(&live, &tx)?;
        if keep_agents {
            kept = retain_current_agents(&live, &tx, &layout)?;
        }
        let mut index =
            live.prepare("SELECT name,digest,created_at FROM backup_artifacts ORDER BY rowid")?;
        let mut rows = index.query([])?;
        while let Some(row) = rows.next()? {
            // A restored schedule ID may refer to a different job, so retain old files as manual backups.
            tx.execute("INSERT INTO backup_artifacts(name,schedule_id,digest,created_at) VALUES(?1,0,?2,?3)",
                params![row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,i64>(2)?])?;
        }
        tx.execute(
            "INSERT INTO operation_logs(resource,action,target,actor,auth_type,status,created_at)
             VALUES('backup','restore',?1,'local','cli','success',unixepoch())",
            [&name],
        )?;
        tx.commit()?;
    }
    check(&staged)?;
    // SQLite commits all pages together, including when the live database uses WAL.
    let previous = super::panel_files::apply(&files)?;
    let committed = (|| -> Result<()> {
        let copy = Backup::new(&staged, &mut live)?;
        ensure!(
            matches!(copy.step(-1)?, StepResult::Done),
            "database busy; restore not committed"
        );
        Ok(())
    })();
    if let Err(error) = committed {
        previous.rollback()?;
        return Err(error);
    }
    check(&live)
        .with_context(|| format!("post-restore verification failed; safety snapshot: {safety}"))?;
    println!(
        "Restored {name}. Kept the current backup inventory and storage accounts. Retained {kept} current agent bindings. Sessions and API tokens cleared. MCP keys and schedules disabled. Operator grants cleared. Review settings before restarting."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::ensure_admin_user;
    use jiff::Timestamp;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn offline_restore_enforces_confirm_checksum_and_revokes_credentials() {
        let dir = TempDirGuard::new("recovery");
        let layout = Layout::new(&dir.0);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        ensure_admin_user(&db, "rootadmin", "very-strong-password").unwrap();

        let now = Timestamp::now().as_second();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO sessions(token,user_id,expires_at,client_ip,created_at) VALUES('s1',1,?1,'127.0.0.1',?2)",
                params![now + 3600, now],
            )?;
            c.execute(
                "INSERT INTO api_tokens(name,scope,token_hash,created_at,member_id) VALUES('ci','admin','h1',?1,1)",
                [now],
            )?;
            c.execute(
                "INSERT INTO mcp_keys(name,member_id,token_hash,tools_json,enabled,expires_at,created_at)
                 VALUES('agent',1,'mh1','[]',1,?1,?2)",
                params![now + 3600, now],
            )?;
            c.execute(
                "INSERT INTO schedules(name,expression,action,enabled,retain,active_from,created_at)
                 VALUES('nightly','0 3 * * *','backup',1,7,0,?1)",
                [now],
            )?;
            c.execute(
                "INSERT INTO settings(key,value,updated_at) VALUES('dashboard_memo','before-disaster',?1)",
                [now],
            )?;
            Ok(())
        })
        .unwrap();

        let snap_name = snapshots::snapshot(&layout, &db, 0, 0).unwrap();
        let snap_sha = snapshots::digest(&layout.backup_dir.join(&snap_name)).unwrap();

        // Simulate post-snapshot live mutation before closing DB handles.
        db.set_setting("dashboard_memo", "corrupted-state").unwrap();
        drop(db);

        // Missing --confirm or mismatched SHA-256 MUST fail safely.
        assert!(
            restore(
                Some(dir.0.clone()),
                snap_name.clone(),
                snap_sha.clone(),
                false
            )
            .is_err()
        );
        assert!(restore(Some(dir.0.clone()), snap_name.clone(), "0".repeat(64), true).is_err());

        // Real offline restore succeeds, reverts data, revokes credentials, and keeps a pre-restore safety snapshot.
        restore(Some(dir.0.clone()), snap_name, snap_sha, true).unwrap();

        let reopened = Database::open(&layout.db_path()).unwrap();
        assert_eq!(
            reopened.get_setting("dashboard_memo").unwrap().as_deref(),
            Some("before-disaster")
        );
        let (sessions, tokens, active_mcp, active_scheds, backups): (i64, i64, i64, i64, i64) =
            reopened
                .with_conn(|c| {
                    Ok((
                        c.query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0))?,
                        c.query_row("SELECT COUNT(*) FROM api_tokens", [], |r| r.get(0))?,
                        c.query_row("SELECT COUNT(*) FROM mcp_keys WHERE enabled = 1", [], |r| {
                            r.get(0)
                        })?,
                        c.query_row(
                            "SELECT COUNT(*) FROM schedules WHERE enabled = 1",
                            [],
                            |r| r.get(0),
                        )?,
                        c.query_row("SELECT COUNT(*) FROM backup_artifacts", [], |r| r.get(0))?,
                    ))
                })
                .unwrap();
        assert_eq!(sessions, 0);
        assert_eq!(tokens, 0);
        assert_eq!(active_mcp, 0);
        assert_eq!(active_scheds, 0);
        assert_eq!(backups, 2); // original snapshot + newly created pre-restore safety snapshot
    }

    #[test]
    fn offline_restore_preserves_live_backup_targets_and_records() {
        let dir = TempDirGuard::new("recovery-objects");
        let layout = Layout::new(&dir.0);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        ensure_admin_user(&db, "rootadmin", "very-strong-password").unwrap();

        let snap_name = snapshots::snapshot(&layout, &db, 0, 0).unwrap();
        let snap_sha = snapshots::digest(&layout.backup_dir.join(&snap_name)).unwrap();

        // Add live cloud storage target + scheduled object backup AFTER the panel snapshot.
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO backup_targets (id, name, kind, endpoint, bucket, region, prefix, username, secret, extra_json, created_at, updated_at)
                 VALUES (9, 'prod-s3', 's3', 'https://s3.example.com', 'bk', 'us-east-1', 'arm', 'ak', 'sk', '{}', 100, 100)",
                [],
            )?;
            c.execute(
                "INSERT INTO backup_records (id, scope, target_name, storage_id, filename, remote_path, size, sha256, status, error, created_at, schedule_id, website_id, source_ref)
                 VALUES (42, 'website', 'example.com', 9, 'site-example.tar.gz', 'bk/site-example.tar.gz', 1024, ?1, 'success', '', 101, 5, 12, '/opt/armilore/www/example.com')",
                ["a".repeat(64)],
            )?;
            Ok(())
        })
        .unwrap();
        drop(db);

        restore(Some(dir.0.clone()), snap_name, snap_sha, true).unwrap();

        let reopened = Database::open(&layout.db_path()).unwrap();
        let (target_name, rec_file, rec_sched): (String, String, i64) = reopened
            .with_conn(|c| {
                Ok((
                    c.query_row("SELECT name FROM backup_targets WHERE id = 9", [], |r| {
                        r.get(0)
                    })?,
                    c.query_row(
                        "SELECT filename FROM backup_records WHERE id = 42",
                        [],
                        |r| r.get(0),
                    )?,
                    c.query_row(
                        "SELECT schedule_id FROM backup_records WHERE id = 42",
                        [],
                        |r| r.get(0),
                    )?,
                ))
            })
            .unwrap();
        assert_eq!(target_name, "prod-s3");
        assert_eq!(rec_file, "site-example.tar.gz");
        assert_eq!(rec_sched, 0);
    }
}
