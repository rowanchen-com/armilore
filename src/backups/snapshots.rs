//! Panel database snapshots, integrity checks, import and retention.

use crate::{config::random_alnum, files::RevisionConflict, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::{Connection, OpenFlags, params};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

/// Set while a backup or verification runs; only one may run at a time.
static BUSY: AtomicBool = AtomicBool::new(false);
struct Lease;
impl Drop for Lease {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}
fn lock() -> Result<Lease> {
    ensure!(
        !BUSY.swap(true, Ordering::AcqRel),
        "another backup operation is running"
    );
    Ok(Lease)
}

pub fn valid_name(name: &str) -> bool {
    name.starts_with("armilore-db-")
        && name.ends_with(".sqlite")
        && name.len() <= 100
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.')
}

pub(crate) fn digest(path: &Path) -> Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    ensure!(metadata.is_file(), "not a regular file");
    use std::os::unix::fs::OpenOptionsExt;
    digest_reader(
        fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?,
    )
}

pub(crate) fn digest_reader(mut file: impl Read) -> Result<String> {
    let mut buf = [0u8; 65536];
    let mut hash = Sha256::new();
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        };
        hash.update(&buf[..n]);
    }
    Ok(hex::encode(hash.finalize()))
}

/// Move the file out of the visible list before removing its index entry. The file
/// can be put back if the SQL transaction fails, including after a process crash.
fn remove_snapshot(
    store: &crate::db::Database,
    dir: &Path,
    name: &str,
    revision: &str,
    retention: Option<(i64, i64, &str)>,
) -> Result<()> {
    ensure!(
        valid_name(name) && dir.symlink_metadata()?.is_dir(),
        "invalid backup path"
    );
    let source = dir.join(name);
    let pending = dir.join(format!(".deleting-{name}"));
    let mut moved = false;
    let result = store.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        if let Some((schedule, retain, hash)) = retention {
            let active: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM schedules s
              JOIN backup_artifacts a ON s.id=a.schedule_id WHERE s.id=?1 AND s.enabled=1
              AND s.retain=?2 AND s.action='backup' AND a.name=?3 AND a.digest=?4)",
                params![schedule, retain, name, hash],
                |r| r.get(0),
            )?;
            if !active {
                return Ok(());
            }
        }
        let selected = source.symlink_metadata()?;
        ensure!(
            selected.is_file() && ops::file_revision(&selected)? == revision,
            RevisionConflict
        );
        ops::rename_exclusive(&source, &pending)?;
        moved = true;
        // A rename changes ctime. Compare the staged inode, size and mtime
        // before removing the database record, even for retention jobs.
        let staged = pending.symlink_metadata()?;
        ensure!(
            staged.is_file()
                && selected.len() == staged.len()
                && selected.modified()? == staged.modified()?,
            RevisionConflict
        );
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                (selected.dev(), selected.ino()) == (staged.dev(), staged.ino()),
                RevisionConflict
            );
        }
        tx.execute("DELETE FROM backup_artifacts WHERE name=?1", [name])?;
        tx.commit()?;
        Ok(())
    });
    if let Err(err) = result {
        if moved {
            ops::rename_exclusive(&pending, &source)
                .context("failed to restore staged snapshot after database error")?;
        }
        return Err(err);
    }
    if moved {
        fs::remove_file(&pending).context("snapshot unregistered; pending file cleanup")?;
    }
    Ok(())
}

pub(crate) fn delete_snapshot(state: &AppState, name: &str, revision: &str) -> Result<()> {
    let _lease = lock()?;
    remove_snapshot(&state.db, &state.layout.backup_dir, name, revision, None)
}

pub(crate) fn recover_pending_deletions(state: &AppState) -> Result<()> {
    let dir = &state.layout.backup_dir;
    for item in fs::read_dir(dir)? {
        let entry = item?;
        let filename = entry.file_name();
        let Some(name) = filename.to_str().and_then(|s| s.strip_prefix(".deleting-")) else {
            continue;
        };
        if !valid_name(name) || !entry.file_type()?.is_file() {
            continue;
        }
        let registered: bool = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM backup_artifacts WHERE name=?1)",
                [name],
                |r| r.get(0),
            )?)
        })?;
        if registered {
            let target = dir.join(name);
            if !target.try_exists()? {
                ops::rename_exclusive(&entry.path(), &target)?;
            }
        } else {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

/// A retrieved snapshot is registered only after the object ledger's digest and
/// the staged SQLite database have both been verified. No live DB replacement.
pub(crate) fn import_snapshot(
    state: &AppState,
    name: &str,
    path: &Path,
    expected: &str,
) -> Result<()> {
    let _lease = lock()?;
    ensure!(valid_name(name), "invalid panel backup name");
    let dest = state.layout.backup_dir.join(name);
    ensure!(
        digest(path)? == expected,
        "retrieved panel snapshot checksum mismatch"
    );
    check_snapshot_file(path)?;
    super::panel_files::extract(
        &state.layout,
        &Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?,
    )?;
    let existed = dest.try_exists()?;
    if existed {
        ensure!(
            digest(&dest)? == expected,
            "a different local snapshot already exists"
        );
    } else {
        fs::hard_link(path, &dest)?;
    }
    let saved=state.db.with_conn(|c|{
        let changed=c.execute("INSERT INTO backup_artifacts(name,schedule_id,digest,created_at) VALUES(?1,0,?2,?3)
             ON CONFLICT(name) DO UPDATE SET digest=excluded.digest WHERE backup_artifacts.digest=excluded.digest",
            params![name,expected,Timestamp::now().as_second()])?;
        ensure!(changed==1,"conflicting panel snapshot registration");
        Ok(())
    });
    if !existed && saved.is_err() {
        let _ = fs::remove_file(&dest);
    }
    saved
}

pub(crate) fn verify_latest(state: &AppState) -> Result<String> {
    let _lease = lock()?;
    let file: String = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT name FROM backup_artifacts ORDER BY rowid DESC LIMIT 1",
            [],
            |r| r.get(0),
        )?)
    })?;
    Ok(format!(
        "{} · SHA-256 {}",
        file,
        verify_locked(state, &file, None)?
    ))
}

pub(crate) fn verify(state: &AppState, name: &str, revision: &str) -> Result<String> {
    let _lease = lock()?;
    verify_locked(state, name, Some(revision))
}

pub(crate) fn registered_digest(state: &AppState, name: &str) -> Result<Option<String>> {
    use rusqlite::OptionalExtension;
    state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT digest FROM backup_artifacts WHERE name=?1",
            [name],
            |row| row.get(0),
        )
        .optional()?)
    })
}

fn verify_locked(state: &AppState, name: &str, revision: Option<&str>) -> Result<String> {
    ensure!(valid_name(name), "invalid backup name");
    let path = state.layout.backup_dir.join(name);
    let expected = registered_digest(state, name)?
        .context("unregistered snapshot; no trusted checksum is available")?;
    let before = path.symlink_metadata()?;
    let current = ops::file_revision(&before)?;
    ensure!(
        revision.is_none_or(|value| value == current),
        RevisionConflict
    );
    let sha = crate::files::checked_sha256(&path, &current, before.len(), |_| Ok(()))?;
    ensure!(sha == expected, "backup checksum mismatch");
    check_snapshot_file(&path)?;
    ensure!(
        ops::metadata_unchanged(&before, &path.symlink_metadata()?)?,
        RevisionConflict
    );
    Ok(sha)
}

fn check_snapshot_file(path: &Path) -> Result<()> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    conn.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    crate::db::require_panel_database(&conn)?;
    let result: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    ensure!(result == "ok", "SQLite integrity check failed");
    let tables: i64 = conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('users','settings','websites','tasks')",
        [],
        |r| r.get(0),
    )?;
    ensure!(tables == 4, "missing Armilore schema");
    Ok(())
}

pub(crate) fn snapshot(
    layout: &crate::config::Layout,
    store: &crate::db::Database,
    id: i64,
    retain: i64,
) -> Result<String> {
    let dir = &layout.backup_dir;
    fs::create_dir_all(dir)?;
    ensure!(
        fs::symlink_metadata(dir)?.is_dir(),
        "invalid backup directory"
    );
    let filename = format!(
        "armilore-db-{}-{}.sqlite",
        Timestamp::now().strftime("%Y%m%d-%H%M%S"),
        random_alnum(12)
    );
    let dest = dir.join(&filename);
    let temp = dir.join(format!(".snapshot-{}", random_alnum(24)));
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    drop(opts.open(&temp)?);
    let result = (|| -> Result<String> {
        let db = Connection::open_with_flags(
            layout.db_path(),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute(
            "VACUUM INTO ?1",
            [temp.to_str().context("invalid backup path")?],
        )?;
        let copy = Connection::open_with_flags(
            &temp,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        copy.execute_batch(
            "PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM sessions; DELETE FROM pending_mfa;
             DELETE FROM settings WHERE key IN ('firewall_pending_toggle','project_backup_resume','compose_backup_resume');
             DELETE FROM node_agent_tokens;",
        )?;
        super::panel_files::include(layout, &copy)?;
        let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        ensure!(check == "ok", "snapshot integrity check failed");
        drop(copy);
        fs::OpenOptions::new().write(true).open(&temp)?.sync_all()?;
        let hash = digest(&temp)?;
        fs::hard_link(&temp, &dest)?;
        let registered = store.with_conn(|c| {
            c.execute(
                "INSERT INTO backup_artifacts(name,schedule_id,digest,created_at) VALUES(?1,?2,?3,?4)",
                params![filename, id, hash, Timestamp::now().as_second()],
            )?;
            Ok(())
        });
        if let Err(err) = registered {
            let _ = fs::remove_file(&dest);
            return Err(err);
        }
        Ok(filename)
    })();
    let _ = fs::remove_file(&temp);
    let name = result?;
    if id > 0 && retain > 0 {
        let old = store.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT name,digest FROM backup_artifacts WHERE schedule_id=?1 ORDER BY rowid DESC LIMIT 32 OFFSET ?2",
            )?;
            let rows = stmt.query_map(params![id, retain], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })?;
        for (item, expected) in old {
            let file = dir.join(&item);
            if !valid_name(&item) || item == name {
                continue;
            }
            let Ok(meta) = file.symlink_metadata() else {
                continue;
            };
            let revision = ops::file_revision(&meta)?;
            if !crate::files::checked_sha256(&file, &revision, meta.len(), |_| Ok(()))
                .is_ok_and(|actual| actual == expected)
            {
                continue;
            }
            remove_snapshot(store, dir, &item, &revision, Some((id, retain, &expected)))?;
        }
    }
    Ok(name)
}

pub async fn backup(state: AppState, id: i64, retain: i64) -> Result<String> {
    let lease = lock()?;
    tokio::task::spawn_blocking(move || {
        let _lease = lease;
        snapshot(&state.layout, &state.db, id, retain)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Layout;
    use crate::db::Database;
    use std::fs;
    use std::path::PathBuf;

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn snapshot_creates_integrity_checked_backup_on_all_platforms() {
        let dir = TempTestDir::new("jobs-backup");
        let layout = Layout::new(dir.0.clone());
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();

        let filename = snapshot(&layout, &db, 0, 0).unwrap();
        assert!(valid_name(&filename));
        let full = layout.backup_dir.join(&filename);
        assert!(full.is_file());
        let sha = digest(&full).unwrap();
        let stored_sha: String = db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT digest FROM backup_artifacts WHERE name = ?1",
                    [&filename],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(sha, stored_sha);
    }
}
