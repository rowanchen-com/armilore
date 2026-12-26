//! SQLite panel snapshot backup, checksum digest, verification, import, and deletion
//! primitives. Kept as an acyclic leaf module so both the scheduler (`jobs`) and the
//! full-object backup engine (`backup_engine`) can depend on it cleanly.

use crate::{config::random_alnum, state::AppState};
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
pub(super) struct Lease;
impl Drop for Lease {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}
pub(super) fn lock() -> Result<Lease> {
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
    let mut file = fs::File::open(path)?;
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
    retention: Option<(i64, i64, &str)>,
) -> Result<()> {
    ensure!(
        valid_name(name) && dir.symlink_metadata()?.is_dir(),
        "invalid backup path"
    );
    let source = dir.join(name);
    let pending = dir.join(format!(".deleting-{name}"));
    ensure!(
        source.symlink_metadata()?.is_file() && !pending.try_exists()?,
        "backup file unavailable"
    );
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
        fs::rename(&source, &pending)?;
        moved = true;
        tx.execute("DELETE FROM backup_artifacts WHERE name=?1", [name])?;
        tx.commit()?;
        Ok(())
    });
    if let Err(err) = result {
        if moved {
            fs::rename(&pending, &source)
                .context("failed to restore staged snapshot after database error")?;
        }
        return Err(err);
    }
    if moved {
        fs::remove_file(&pending).context("snapshot unregistered; pending file cleanup")?;
    }
    Ok(())
}

pub(crate) fn delete_snapshot(state: &AppState, name: &str) -> Result<()> {
    let _lease = lock()?;
    remove_snapshot(&state.db, &state.layout.backup_dir, name, None)
}

pub(super) fn recover_pending_deletions(state: &AppState) -> Result<()> {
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
                fs::rename(entry.path(), target)?;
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

pub fn verify(state: &AppState, name: &str) -> Result<String> {
    let _lease = lock()?;
    verify_locked(state, name)
}

pub(super) fn verify_locked(state: &AppState, name: &str) -> Result<String> {
    ensure!(valid_name(name), "invalid backup name");
    let path = state.layout.backup_dir.join(name);
    let sha = digest(&path)?;
    let known = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT digest FROM backup_artifacts WHERE name=?1")?;
        Ok(stmt
            .query_row([name], |r| r.get::<_, String>(0))
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                _ => Err(e),
            })?)
    })?;
    let expected = known.context("unregistered snapshot; no trusted checksum is available")?;
    ensure!(sha == expected, "backup checksum mismatch");
    check_snapshot_file(&path)?;
    Ok(sha)
}

fn check_snapshot_file(path: &Path) -> Result<()> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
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
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    drop(opts.open(&temp)?);
    let result = (|| -> Result<String> {
        let db = Connection::open_with_flags(layout.db_path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute(
            "VACUUM INTO ?1",
            [temp.to_str().context("invalid backup path")?],
        )?;
        let copy = Connection::open(&temp)?;
        copy.execute_batch(
            "PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM sessions; DELETE FROM pending_mfa;
             DELETE FROM settings WHERE key='firewall_pending_toggle';
             DELETE FROM node_agent_tokens;",
        )?;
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
            if !valid_name(&item) || item == name || digest(&file).ok().as_ref() != Some(&expected)
            {
                continue;
            }
            remove_snapshot(store, dir, &item, Some((id, retain, &expected)))?;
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
