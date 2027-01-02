//! Initial and repeat uploads share the same destination, object key and ledger entry.
use super::{StorageTarget, resolve_record_file, snapshots, storage};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, params};
use std::path::Path;

pub(super) async fn send(
    state: &AppState,
    id: i64,
    target: &StorageTarget,
    path: &Path,
    filename: &str,
    sha: &str,
) -> Result<(String, &'static str, String)> {
    let (mut remote,retries):(String,u8)=state.db.with_conn(|c| Ok(c.query_row(
        "SELECT b.remote_path,coalesce(d.retries,0) FROM backup_records b LEFT JOIN schedule_delivery d ON d.schedule_id=b.schedule_id WHERE b.id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?)))?))?;
    let mut failures = Vec::new();
    if remote.is_empty() {
        match deliver(state, target, path, filename, sha, retries).await {
            Ok(key) => {
                state.db.with_conn(|c|{c.execute("UPDATE backup_records SET remote_path=?1 WHERE id=?2 AND status='uploading'",params![key,id])?;Ok(())})?;
                remote = key;
            }
            Err(error) => failures.push(format!("#{}: {error}", target.id)),
        }
    }
    for (mirror, stored) in mirrors(state, id)? {
        if !stored.is_empty() {
            continue;
        }
        let destination = storage::targets::load(&state.db, mirror)?;
        match deliver(state, &destination, path, filename, sha, retries).await {
            Ok(key) => state.db.with_conn(|c| {
                c.execute(
                    "UPDATE backup_mirrors SET remote=?1 WHERE record_id=?2 AND target_id=?3",
                    params![key, id, mirror],
                )?;
                Ok(())
            })?,
            Err(error) => failures.push(format!("#{mirror}: {error}")),
        }
    }
    let (status, message) = if failures.is_empty() {
        ("success", String::new())
    } else {
        (
            "partial",
            format!("local ok; remote upload failed: {}", failures.join("; ")),
        )
    };
    state.db.with_conn(|c| {
        ensure!(
            c.execute(
                "UPDATE backup_records SET remote_path=?1,status=?2,error=?3
             WHERE id=?4 AND status='uploading' AND storage_id=?5 AND sha256=?6",
                params![remote, status, message, id, target.id, sha]
            )? == 1,
            "could not finalize backup record"
        );
        Ok(())
    })?;
    Ok((remote, status, message))
}

pub(super) fn mirrors(state: &AppState, id: i64) -> Result<Vec<(i64, String)>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT target_id,remote FROM backup_mirrors WHERE record_id=?1 ORDER BY target_id",
        )?;
        let rows = stmt
            .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    })
}

async fn deliver(
    state: &AppState,
    target: &StorageTarget,
    path: &Path,
    filename: &str,
    sha: &str,
    retries: u8,
) -> Result<String> {
    for attempt in 0..=retries {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(1 << (attempt - 1))).await;
            super::copies::verify_local(path, sha).await?;
        }
        let result =
            storage::upload_backup(state.layout.cert_dir(), target, path, filename, sha).await;
        if result.is_ok() || attempt == retries {
            return result;
        }
    }
    anyhow::bail!("invalid upload attempts")
}

/// Called under the backup lock. Never rebuild the archive or accept a new destination.
pub(crate) async fn retry(state: &AppState, id: i64, storage_id: i64, sha: &str) -> Result<()> {
    ensure!(
        storage_id > 0 && !sha.is_empty(),
        "missing backup selection"
    );
    let (scope,name,size)=state.db.with_conn(|c|{
        c.query_row(
            "SELECT scope,filename,size FROM backup_records WHERE id=?1 AND storage_id=?2 AND sha256=?3
             AND status='partial' AND restore_state<>'applying'",
            params![id,storage_id,sha],|r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,u64>(2)?))
        ).optional()?.context("upload already completed or backup selection changed")
    })?;
    let target = storage::targets::load(&state.db, storage_id)?;
    let path = resolve_record_file(state, &scope, &name)?;
    let file = path.clone();
    ensure!(
        path.symlink_metadata()?.len() == size
            && tokio::task::spawn_blocking(move || snapshots::digest(&file)).await?? == sha,
        "stored archive has changed; upload cancelled"
    );
    state.db.with_conn(|c| {
        ensure!(c.execute(
            "UPDATE backup_records SET status='uploading',error='' WHERE id=?1 AND status='partial'
             AND storage_id=?2 AND sha256=?3 AND restore_state<>'applying'",
            params![id,storage_id,sha])?==1,"backup record changed");
        Ok(())
    })?;
    let (_, status, message) = send(state, id, &target, &path, &name, sha).await?;
    ensure!(status == "success", "{message}");
    Ok(())
}
