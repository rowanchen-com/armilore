//! A retention policy owns only successful copies of one schedule and destination.
//! Manual copies, partial transfers and restore safety records are never pruned.
use super::{jobs, load_storage_target, record_path, recovery, storage};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use rusqlite::params;

pub(crate) async fn remove(state: &AppState, id: i64, scheduled: bool) -> Result<String> {
    recovery::ensure_deletable(state, id)?;
    let (scope,name,storage_id,remote,digest):(String,String,i64,String,String)=state.db.with_conn(|c|Ok(c.query_row(
        "SELECT scope,filename,storage_id,remote_path,sha256 FROM backup_records WHERE id=?1 AND status<>'uploading'",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?))?;
    let local = record_path(state, &scope, &name)?;
    if scheduled && local.try_exists()? {
        let file = local.clone();
        ensure!(
            tokio::task::spawn_blocking(move || jobs::digest(&file)).await?? == digest,
            "retention skipped a changed local file"
        );
    }
    if !remote.is_empty() {
        ensure!(
            remote.rsplit('/').next() == Some(name.as_str()),
            "recorded remote filename does not match the backup"
        );
        let target = load_storage_target(state, storage_id)?.context("remote target is missing")?;
        storage::delete_remote(state.layout.cert_dir(), &target, &remote).await?;
        state.db.with_conn(|c| {
            c.execute(
                "UPDATE backup_records SET remote_path='' WHERE id=?1 AND remote_path=?2",
                params![id, remote],
            )?;
            Ok(())
        })?;
    }
    if scope == "panel" {
        if scheduled && local.try_exists()? {
            jobs::delete_snapshot(state, &name)?;
        }
    } else {
        match std::fs::remove_file(local) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    state.db.with_conn(|c| {
        ensure!(
            c.execute(
                "DELETE FROM backup_records WHERE id=?1 AND filename=?2",
                params![id, name]
            )? == 1,
            "backup changed"
        );
        Ok(())
    })?;
    Ok(name)
}

pub(crate) async fn after_success(
    state: &AppState,
    schedule: i64,
    id: i64,
    retain: i64,
) -> Result<usize> {
    let _guard = crate::ops::lock_resource("schedules").await;
    let candidates=state.db.with_conn(|c|{
        let linked=c.execute(
            "UPDATE backup_records SET schedule_id=?1 WHERE id=?2 AND status='success' AND EXISTS(
               SELECT 1 FROM schedules s WHERE s.id=?1 AND s.enabled=1 AND s.action='object_backup' AND s.retain=?3
                 AND s.target=backup_records.target_name AND s.backup_scope=backup_records.scope
                 AND s.database_name=backup_records.database_name AND s.storage_id=backup_records.storage_id)",
            params![schedule,id,retain])?;
        if linked==0||retain<=0{return Ok(Vec::new());}
        let mut stmt=c.prepare(
            "SELECT b.id FROM backup_records b JOIN backup_records fresh ON fresh.id=?1
             WHERE b.schedule_id=fresh.schedule_id AND b.scope=fresh.scope AND b.target_name=fresh.target_name
               AND b.storage_id=fresh.storage_id AND b.database_name=fresh.database_name AND b.source_ref=fresh.source_ref
               AND b.status='success' AND b.restore_state NOT IN ('failed','interrupted','applying')
               AND NOT EXISTS(SELECT 1 FROM backup_records p WHERE p.safety_id=b.id)
             ORDER BY b.id DESC LIMIT 32 OFFSET ?2")?;
        let rows=stmt.query_map(params![id,retain],|r|r.get::<_,i64>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let count = candidates.len();
    for old in candidates {
        let name = remove(state, old, true)
            .await
            .with_context(|| format!("backup succeeded, pruning record #{old} failed"))?;
        state
            .db
            .log_operation("backup", "prune", &name, "scheduler", "", "success");
    }
    Ok(count)
}
