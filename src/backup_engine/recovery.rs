//! Object recovery runs under the backup resource lock. Only the registered
//! filename, digest and original remote path may be used to retrieve an object.
use super::{jobs, load_storage_target, record_path, storage};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use std::fs;
use std::path::PathBuf;

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_dir_all(&self.0) {
            tracing::warn!("backup staging cleanup {}: {e}", self.0.display());
        }
    }
}

pub(crate) async fn retrieve(state: &AppState, id: i64) -> Result<()> {
    let (scope, filename, storage_id, remote, size, sha): (
        String,
        String,
        i64,
        String,
        u64,
        String,
    ) = state.db.with_conn(|c| {
        Ok(c.query_row(
        "SELECT scope,filename,storage_id,remote_path,size,sha256 FROM backup_records WHERE id=?1",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get::<_, i64>(4)?.max(0) as u64,r.get(5)?))
    )?)
    })?;
    ensure!(
        storage_id > 0 && !remote.is_empty() && size > 0 && sha.len() == 64,
        "missing registered cloud copy"
    );
    let target =
        load_storage_target(state, storage_id)?.context("storage target no longer exists")?;
    let dest = record_path(state, &scope, &filename)?;
    let parent = dest.parent().context("missing backup directory")?;
    ensure!(
        state.layout.backup_dir.symlink_metadata()?.is_dir(),
        "invalid backup directory"
    );
    if !parent.try_exists()? {
        fs::create_dir(parent)?;
    }
    ensure!(parent.symlink_metadata()?.is_dir(), "invalid backup folder");
    let tmp = parent.join(format!(".retrieve-{}", uuid::Uuid::new_v4().simple()));
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&tmp)?;
    let stage = Staging(tmp);
    let path = stage.0.join("payload");
    storage::download_backup(
        state.layout.cert_dir(),
        &target,
        &remote,
        &filename,
        &path,
        size,
    )
    .await?;
    let state = state.clone();
    tokio::task::spawn_blocking(move || -> Result<()> {
        let _stage = stage;
        let meta = path.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() == size,
            "cloud backup size mismatch"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        }
        fs::File::open(&path)?.sync_all()?;
        if scope == "panel" {
            return jobs::import_snapshot(&state, &filename, &path, &sha);
        }
        ensure!(
            jobs::digest(&path)? == sha,
            "cloud backup checksum mismatch"
        );
        // No overwrite even if another process created a file during the transfer.
        if dest.try_exists()? {
            ensure!(
                jobs::digest(&dest)? == sha,
                "local copy differs; preserve or move it before retrieving"
            );
        } else {
            fs::hard_link(&path, &dest)?;
        }
        Ok(())
    })
    .await?
}

pub(super) fn begin(state: &AppState, id: i64, safety: i64) -> Result<()> {
    state.db.with_conn(|c|{
        let changed=c.execute(
            "UPDATE backup_records SET restore_state='applying', restore_error='',restore_time=?1,
               safety_id=CASE WHEN restore_state IN ('failed','interrupted') AND safety_id>0 THEN safety_id ELSE ?2 END
             WHERE id=?3 AND restore_state<>'applying'",
            params![Timestamp::now().as_second(),safety,id])?;
        ensure!(changed==1,"backup record no longer available");
        Ok(())
    })
}

pub(super) fn finish(state: &AppState, id: i64, error: Option<&str>) -> Result<()> {
    let message = error
        .unwrap_or_default()
        .chars()
        .take(2048)
        .collect::<String>();
    state.db.with_conn(|conn|{
        let tx=conn.unchecked_transaction()?;
        let now=Timestamp::now().as_second();
        let changed=tx.execute(
            "UPDATE backup_records SET restore_state=?1,restore_error=?2,restore_time=?3
             WHERE id=?4 AND restore_state='applying'",
            params![if error.is_none(){"restored"}else{"failed"},message,now,id])?;
        ensure!(changed==1,"recovery state changed");
        if error.is_none(){
            tx.execute("UPDATE backup_records SET restore_state='recovered',restore_time=?1,restore_error=''
               WHERE safety_id=?2 AND restore_state IN ('failed','interrupted')",params![now,id])?;
        }
        tx.commit()?;
        Ok(())
    })
}

pub(crate) fn ensure_deletable(state: &AppState, id: i64) -> Result<()> {
    state.db.with_conn(|c|{
        let protected:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM backup_records
            WHERE (safety_id=?1 OR (id=?1 AND safety_id>0)) AND restore_state IN ('applying','failed','interrupted'))",
            [id],|r|r.get(0))?;
        ensure!(!protected,"unresolved restore; keep the original and safety copy until recovery succeeds");
        Ok(())
    })
}
