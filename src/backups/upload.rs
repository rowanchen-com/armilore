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
    let result = storage::upload_backup(state.layout.cert_dir(), target, path, filename, sha).await;
    let (remote, status, message) = match result {
        Ok(key) => (key, "success", String::new()),
        Err(error) => (
            String::new(),
            "partial",
            format!("local ok; remote upload failed: {error}"),
        ),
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

/// Called under the backup lock. Never rebuild the archive or accept a new destination.
pub(crate) async fn retry(state: &AppState, id: i64, storage_id: i64, sha: &str) -> Result<()> {
    ensure!(
        storage_id > 0 && !sha.is_empty(),
        "missing backup selection"
    );
    let (scope,name,size)=state.db.with_conn(|c|{
        c.query_row(
            "SELECT scope,filename,size FROM backup_records WHERE id=?1 AND storage_id=?2 AND sha256=?3
             AND remote_path='' AND status='partial' AND restore_state<>'applying'",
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
             AND storage_id=?2 AND sha256=?3 AND remote_path='' AND restore_state<>'applying'",
            params![id,storage_id,sha])?==1,"backup record changed");
        Ok(())
    })?;
    let (_, status, message) = send(state, id, &target, &path, &name, sha).await?;
    ensure!(status == "success", "{message}");
    Ok(())
}
