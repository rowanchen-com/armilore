//! A retention policy owns only successful copies of one schedule and destination.
//! Manual copies, partial transfers and restore safety records are never pruned.
use super::copies::{self, RemoteCopy};
use super::{record_path, restore, storage};
use crate::state::AppState;
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, params};

pub(crate) async fn remove(state: &AppState, id: i64, scheduled: bool) -> Result<String> {
    restore::ensure_deletable(state, id, None)?;
    let (scope,name,storage_id,remote,digest):(String,String,i64,String,String)=state.db.with_conn(|c|Ok(c.query_row(
        "SELECT scope,filename,storage_id,remote_path,sha256 FROM backup_records WHERE id=?1 AND status<>'uploading'",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?))?;
    let local = record_path(state, &scope, &name)?;
    // A manual deletion leaves an independently managed panel snapshot in place.
    let before = if scope == "panel" && !scheduled {
        None
    } else {
        match local.symlink_metadata() {
            Ok(meta) => {
                copies::verify_local(&local, &digest).await?;
                ensure!(
                    crate::ops::metadata_unchanged(&meta, &local.symlink_metadata()?)?,
                    "local file changed during verification"
                );
                Some(meta)
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => return Err(err.into()),
        }
    };
    for (target_id, key) in super::upload::mirrors(state, id)? {
        if key.is_empty() {
            continue;
        }
        let target = storage::targets::load(&state.db, target_id)?;
        storage::delete_remote(state.layout.cert_dir(), &target, &key, &name).await?;
        state.db.with_conn(|c| {
            c.execute(
                "DELETE FROM backup_mirrors WHERE record_id=?1 AND target_id=?2 AND remote=?3",
                params![id, target_id, key],
            )?;
            Ok(())
        })?;
    }
    if !remote.is_empty() {
        ensure!(
            remote.rsplit('/').next() == Some(name.as_str()),
            "recorded remote filename does not match the backup"
        );
        let target = storage::targets::load(&state.db, storage_id)?;
        storage::delete_remote(state.layout.cert_dir(), &target, &remote, &name).await?;
        state.db.with_conn(|c| {
            c.execute(
                "UPDATE backup_records SET remote_path='',remote_checked_at=0,remote_check_ok=0,remote_check_task=NULL WHERE id=?1 AND remote_path=?2",
                params![id, remote],
            )?;
            Ok(())
        })?;
    }
    if let Some(meta) = before {
        copies::unlink(state, &scope, &name, &local, &meta)?;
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

struct LocalCandidate {
    id: i64,
    scope: String,
    name: String,
    size: u64,
}

struct Policy {
    revision: i64,
    owner: Option<i64>,
    local: i64,
    expire: Vec<i64>,
    release: Vec<LocalCandidate>,
}

const CURRENT_POLICY: &str = "SELECT s.revision,s.local_retain,run.task_id FROM schedules s
     LEFT JOIN schedule_runs run ON run.schedule_id=s.id AND run.task_id IN (
       SELECT task_id FROM backup_task_records WHERE record_id=?2
       UNION ALL SELECT task_id FROM schedule_backup_results WHERE record_id=?2)
     WHERE s.id=?1 AND s.enabled=1 AND s.action='object_backup' AND s.retain=?3
       AND (run.task_id IS NULL OR (run.schedule_revision=s.revision AND run.superseded=0
          AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=run.task_id AND t.status='running')))";

const LINK_RECORD: &str = "UPDATE backup_records SET schedule_id=?1 WHERE id=?2 AND status='success' AND resume_failed=0 AND (schedule_id=?1 OR (schedule_id=0 AND ?4 IS NULL)) AND EXISTS(
       SELECT 1 FROM schedules s WHERE s.id=?1 AND s.enabled=1 AND s.action='object_backup' AND s.retain=?3
         AND s.storage_id=backup_records.storage_id AND s.directory_excludes=backup_records.directory_excludes
         AND s.directory_identity=backup_records.directory_identity AND s.project_revision=backup_records.project_revision
         AND ((s.backup_scope=backup_records.scope AND s.database_name=backup_records.database_name
               AND s.website_database IS backup_records.website_database
               AND s.install_id=backup_records.install_id AND s.website_id=backup_records.website_id
               AND (s.backup_scope='website' OR s.target=backup_records.target_name))
           OR (((s.backup_scope='websites' AND backup_records.scope='website')
                OR (s.backup_scope='databases' AND backup_records.scope=CASE WHEN s.target='instance' THEN 'instance_database' ELSE 'database' END))
               AND EXISTS(SELECT 1 FROM schedule_backup_results result
                   JOIN schedule_runs run ON run.task_id=result.task_id
                   WHERE run.schedule_id=s.id AND result.record_id=backup_records.id
                     AND result.website_id=backup_records.website_id
                     AND result.database_name=backup_records.database_name
                     AND result.website_database IS backup_records.website_database
                     AND result.target=backup_records.target_name))))";

const MATCHING_COPIES: &str = "SELECT b.id,b.scope,b.filename,b.size FROM backup_records b JOIN backup_records fresh ON fresh.id=?1
     WHERE b.schedule_id=fresh.schedule_id AND b.scope=fresh.scope AND (b.website_id>0 OR b.target_name=fresh.target_name)
       AND (?4=0 OR (b.local_released_at=0 AND b.remote_path<>'' AND b.id>?5))
       AND b.website_id=fresh.website_id AND b.install_id=fresh.install_id AND b.storage_id=fresh.storage_id AND b.database_name=fresh.database_name AND b.source_ref=fresh.source_ref AND b.directory_excludes=fresh.directory_excludes
       AND b.directory_identity=fresh.directory_identity AND b.project_revision=fresh.project_revision AND b.website_database IS fresh.website_database
       AND b.status='success' AND b.resume_failed=0 AND b.restore_state NOT IN ('failed','interrupted','applying','files_recovered')
       AND NOT EXISTS(SELECT 1 FROM backup_records p WHERE p.safety_id=b.id)
       AND NOT EXISTS(SELECT 1 FROM settings prev WHERE b.scope='app' AND prev.key='previous_config:'||b.install_id
           AND json_extract(CASE WHEN json_valid(prev.value) THEN prev.value END,'$.backup_record')=b.id)
       AND (b.id=fresh.id OR NOT EXISTS(
           SELECT 1 FROM backup_task_records x JOIN tasks t ON t.id=x.task_id
           WHERE x.record_id=b.id AND t.status='running'))
     ORDER BY b.id DESC LIMIT ?3 OFFSET ?2";

fn plan(state: &AppState, schedule: i64, id: i64, retain: i64) -> Result<Option<Policy>> {
    state.db.with_conn(|c| {
        let Some((revision, local, owner)) = c
            .query_row(CURRENT_POLICY, params![schedule, id, retain], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                ))
            })
            .optional()?
        else {
            return Ok(None);
        };
        let linked = c.execute(LINK_RECORD, params![schedule, id, retain, owner])?;

        if linked == 0 || (retain <= 0 && local < 0) {
            return Ok(None);
        }
        let mut policy = Policy {
            revision,
            owner,
            local,
            expire: Vec::new(),
            release: Vec::new(),
        };
        let mut stmt = c.prepare(MATCHING_COPIES)?;

        // Keep the existing per-run bound for each operation. Already released
        // rows count against cloud retention only.
        if retain > 0 {
            let rows = stmt.query_map(params![id, retain, 32, false, 0], |r| r.get::<_, i64>(0))?;
            policy.expire = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        }
        if local >= 0 && owner.is_some() {
            let cutoff = policy.expire.first().copied().unwrap_or(0);
            let rows = stmt.query_map(params![id, 0, local + 32, true, cutoff], |r| {
                Ok(LocalCandidate {
                    id: r.get(0)?,
                    scope: r.get(1)?,
                    name: r.get(2)?,
                    size: r.get(3)?,
                })
            })?;
            policy.release = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        }
        Ok(Some(policy))
    })
}

pub(crate) async fn after_success(
    state: &AppState,
    schedule: i64,
    id: i64,
    retain: i64,
) -> Result<usize> {
    let policy = {
        let _guard = crate::ops::lock_resource("schedules").await;
        plan(state, schedule, id, retain)?
    };
    let Some(policy) = policy else { return Ok(0) };
    if let Some(owner) = policy.owner {
        let mut keep = policy.local;
        let mut released = 0;
        for LocalCandidate {
            id: old,
            scope,
            name,
            size,
        } in policy.release
        {
            if released >= 32 {
                break;
            }
            let path = record_path(state, &scope, &name)?;
            let meta = match path.symlink_metadata() {
                Ok(meta) => meta,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err.into()),
            };
            ensure!(
                meta.is_file() && meta.len() == size,
                "backup succeeded, local file #{old} changed, cleanup stopped"
            );
            if keep > 0 {
                keep -= 1;
                continue;
            }
            let copy = RemoteCopy::load(state, old)?;
            copy.release(state, owner, Some((schedule, policy.revision)))
                .await
                .map_err(|err| {
                    anyhow::anyhow!("backup succeeded, local cleanup of #{old} failed: {err:#}")
                })?;
            released += 1;
            state.db.log_operation(
                "backup",
                "release_local",
                &copy.name,
                "scheduler",
                "",
                "success",
            );
        }
    }
    if policy.expire.is_empty() {
        return Ok(0);
    }
    let _guard = crate::ops::lock_resource("schedules").await;
    let active = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND revision=?2 AND enabled=1)",
            params![schedule, policy.revision],
            |r| r.get::<_, bool>(0),
        )?)
    })?;
    if !active {
        return Ok(0);
    }
    let count = policy.expire.len();
    for old in policy.expire {
        let name = remove(state, old, true).await.map_err(|err| {
            anyhow::anyhow!("backup succeeded, pruning record #{old} failed: {err:#}")
        })?;
        state
            .db
            .log_operation("backup", "prune", &name, "scheduler", "", "success");
    }
    Ok(count)
}
