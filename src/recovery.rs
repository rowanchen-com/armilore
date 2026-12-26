//! Offline SQLite restore. The running panel holds the same exclusive data-root lock.
use crate::{cli::resolve_root, config::Layout, db::Database, jobs};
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
        "SELECT n.id,n.name,n.host,n.endpoint,n.created_at,a.token_hash,a.token_plain,
            a.ca_pem,a.client_cert_pem,a.client_key_pem,a.server_cert_pem,a.created_at
        FROM host_nodes n JOIN node_agent_tokens a ON n.id=a.node_id
        WHERE a.token_plain<>'' AND a.server_cert_pem<>'' AND n.endpoint<>''",
    )?;
    let mut rows = stmt.query([])?;
    let mut kept = 0;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let same: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_nodes
            WHERE id=?1 AND name=?2 AND host=?3 AND endpoint=?4 AND created_at=?5)",
            params![
                id,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?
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
            "INSERT INTO node_agent_tokens(node_id,token_hash,token_plain,ca_pem,client_cert_pem,client_key_pem,server_cert_pem,created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id,hash,token,row.get::<_,String>(7)?,client,key,row.get::<_,String>(10)?,row.get::<_,i64>(11)?])?;
    }
    Ok(kept)
}

/// Restore the live object ledger together with its current storage endpoints.
/// Reusing a storage id from an older snapshot could send operations to another account.
fn keep_backup_inventory(live: &Connection, staged: &rusqlite::Transaction<'_>) -> Result<()> {
    // The offline lock is held and stage_for_restore checked the schemas.
    // Do not attach a writable live file to the staged connection.
    staged.execute_batch(
        "DELETE FROM backup_records;
         DELETE FROM backup_targets;
         UPDATE task_checkpoints SET recoverable=0;",
    )?;
    for table in ["backup_targets", "backup_records"] {
        let mut select = live.prepare(&format!("SELECT * FROM {table} ORDER BY id"))?;
        let cols: Vec<String> = select.column_names().map(str::to_owned).collect();
        ensure!(
            cols.iter()
                .all(|s| s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')),
            "unexpected column"
        );
        let slots = vec!["?"; cols.len()].join(",");
        let mut insert = staged.prepare(&format!(
            "INSERT INTO {table} ({}) VALUES ({slots})",
            cols.join(",")
        ))?;
        let count = cols.len();
        let mut rows = select.query([])?;
        while let Some(row) = rows.next()? {
            let values = (0..count)
                .map(|i| row.get::<_, rusqlite::types::Value>(i))
                .collect::<rusqlite::Result<Vec<_>>>()?;
            insert.execute(rusqlite::params_from_iter(values))?;
        }
    }
    // Restored schedules start paused. Retention must never apply retroactively.
    staged.execute_batch("UPDATE backup_records SET schedule_id=0;
        UPDATE host_nodes SET agent_status='unknown',ssh_status='unknown',ssh_last_seen=0,ssh_latency_ms=0,agent_latency_ms=0;")?;
    Ok(())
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
    ensure!(jobs::valid_name(&name), "invalid backup name");
    let layout = Layout::new(std::path::absolute(resolve_root(root, false))?);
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
    let mut live =
        Connection::open_with_flags(layout.db_path(), OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let switching: bool = live.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key='firewall_pending_toggle')",
        [],
        |r| r.get(0),
    )?;
    ensure!(
        !switching,
        "pending firewall switch: restart the panel and confirm or revert it before restoring"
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
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut output = opts.open(&temp)?;
    let stage = Stage(temp);
    std::io::copy(&mut fs::File::open(&origin)?, &mut output)?;
    output.sync_all()?;
    drop(output);
    ensure!(
        jobs::digest(&stage.0)? == expected,
        "backup checksum mismatch"
    );
    let mut staged = Connection::open_with_flags(&stage.0, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    staged.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;")?;
    check(&staged)?;
    crate::db::stage_for_restore(&mut staged, &live)?;
    check(&staged)?;

    let store = Database::open(&layout.db_path())?;
    let safety = jobs::snapshot(&layout, &store, 0, 0)?;
    let safety_digest = jobs::digest(&layout.backup_dir.join(&safety))?;
    println!("Pre-restore snapshot {safety}  SHA-256 {safety_digest}");
    drop(store);
    let mut kept = 0;
    // Retain the live backup index so even the newly created safety copy stays recoverable.
    {
        let tx = staged.transaction()?;
        tx.execute_batch(
            "DELETE FROM sessions; DELETE FROM pending_mfa; DELETE FROM api_tokens;
            UPDATE mcp_keys SET enabled=0; UPDATE schedules SET enabled=0;
            DELETE FROM app_grants;
            DELETE FROM settings WHERE key IN ('catalog_index_cache','firewall_pending_toggle');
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
    {
        let copy = Backup::new(&staged, &mut live)?;
        ensure!(
            matches!(copy.step(-1)?, StepResult::Done),
            "database busy; restore not committed"
        );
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

        let snap_name = jobs::snapshot(&layout, &db, 0, 0).unwrap();
        let snap_sha = jobs::digest(&layout.backup_dir.join(&snap_name)).unwrap();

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

        let snap_name = jobs::snapshot(&layout, &db, 0, 0).unwrap();
        let snap_sha = jobs::digest(&layout.backup_dir.join(&snap_name)).unwrap();

        // Add live cloud storage target + scheduled object backup AFTER the panel snapshot.
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO backup_targets (id, name, kind, endpoint, bucket, region, prefix, username, secret, extra_json, created_at, updated_at)
                 VALUES (9, 'prod-s3', 's3', 'https://s3.example.com', 'bk', 'us-east-1', 'arm', 'ak', 'sk', '{}', 100, 100)",
                [],
            )?;
            c.execute(
                "INSERT INTO backup_records (id, scope, target_name, storage_id, filename, remote_path, size, sha256, status, error, created_at, schedule_id)
                 VALUES (42, 'website', 'example.com', 9, 'site-example.tar.gz', 'bk/site-example.tar.gz', 1024, ?1, 'success', '', 101, 5)",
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
