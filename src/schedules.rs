//! Scheduled jobs: zoned Cron rules and the per-minute scheduler.

pub(crate) mod backup_set;
pub(crate) mod calendar;
mod cron;
pub(crate) mod database_targets;
pub(crate) mod http_requests;
pub(crate) mod maintenance;
pub(crate) mod site_targets;
use calendar::Calendar;

use crate::backups::snapshots;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use std::time::Duration;

enum ScheduledAction {
    Snapshot,
    Verify,
    Http(String),
    Shell(String),
    CleanLogs,
    RenewCertificates,
    BackupSet {
        storage: i64,
        sql: bool,
        instance: Option<Box<database_targets::InstanceSelection>>,
    },
    ObjectBackup {
        scope: String,
        target: String,
        storage: i64,
        database: String,
        website_id: i64,
        install_id: i64,
        directory_excludes: String,
        directory_identity: String,
        project_revision: String,
        website_database: Option<String>,
    },
}

struct ScheduledRun {
    task: i64,
    retain: i64,
    action: ScheduledAction,
}

enum Trigger {
    Timer(i64),
    Manual(i64, Option<BackupRetry>),
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BackupRetry {
    selection: String,
    task_id: i64,
    count: usize,
}

/// Reserve the time slot and task together. Manual runs use a distinct negative slot.
fn reserve_run(state: &AppState, id: i64, trigger: Trigger) -> Result<Option<ScheduledRun>> {
    let now = Timestamp::now();
    state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let (label, action, expression, target, enabled, retain, active_from, revision, timezone) =
            tx.query_row(
                "SELECT name,action,expression,target,enabled,retain,active_from,revision,timezone
             FROM schedules WHERE id=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, bool>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, String>(8)?,
                    ))
                },
            )?;
        let minute = match trigger {
            Trigger::Manual(expected, _) => {
                ensure!(
                    revision == expected,
                    "schedule changed, reload before running"
                );
                None
            }
            Trigger::Timer(slot) => {
                if !enabled || active_from > slot {
                    return Ok(None);
                }
                let calendar = Calendar::parse(&expression, &timezone)?;
                let seconds = slot.checked_mul(60).context("invalid schedule time")?;
                if !calendar.matches(Timestamp::from_second(seconds)?) {
                    return Ok(None);
                }
                Some(slot)
            }
        };
        let operation = if action == "http" {
            ScheduledAction::Http(http_requests::payload(&tx, id, revision)?)
        } else if action == "object_backup" {
            let (scope, storage, database, website_id, install_id, directory_excludes, directory_identity,project_revision,website_database) = tx
                .query_row(
                    "SELECT s.backup_scope,s.storage_id,s.database_name,w.id,app.id,s.directory_excludes,s.directory_identity,s.project_revision,s.website_database
                 FROM schedules s LEFT JOIN app_installs app ON s.backup_scope='app' AND s.target=app.name
               AND s.install_id=app.id AND app.deployment='container'
                 LEFT JOIN websites w ON s.backup_scope='website'
                   AND s.website_id=w.id AND w.primary_domain=s.target AND w.site_type IN ('static','php')
                 WHERE s.id=?1",
                    [id],
                    |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,
                        r.get::<_,Option<i64>>(3)?,r.get::<_,Option<i64>>(4)?,
                        r.get::<_,String>(5)?,r.get::<_,String>(6)?,r.get::<_,String>(7)?,r.get::<_,Option<String>>(8)?)),
                )?;
            if scope == "app" && install_id.is_none() {
                ensure!(minute.is_some(), "application changed; select the backup target again");
                return Ok(None);
            }
            if scope == "website" && website_id.is_none() {
                ensure!(
                    minute.is_some(),
                    "website changed; select the backup target again"
                );
                return Ok(None);
            }
            ensure!(
                matches!(scope.as_str(), "panel" | "website" | "websites" | "app" | "database" | "databases" | "directory" | "compose")
                    && !target.is_empty()
                    && storage >= 0,
                "invalid backup policy"
            );
            if matches!(scope.as_str(),"websites"|"databases") {
                let instance=database_targets::InstanceSelection::load(&tx,id)?;
                ensure!(instance.is_some()==(scope=="databases" && target=="instance"),"invalid container database policy");
                ScheduledAction::BackupSet { storage, sql:scope=="databases", instance }
            } else {
                ScheduledAction::ObjectBackup {
                    scope,
                    target:target.clone(),
                    storage,
                    database,
                    website_id: website_id.unwrap_or_default(),
                    install_id: install_id.unwrap_or_default(),
                    directory_excludes,
                    directory_identity,
                    project_revision,
                    website_database,
                }
            }
        } else {
            match action.as_str() {
                "backup" => ScheduledAction::Snapshot,
                "verify" => ScheduledAction::Verify,
                "shell" => ScheduledAction::Shell(maintenance::payload(&tx,id,revision)?),
                "log_cleanup" => ScheduledAction::CleanLogs,
                "cert_renew" => ScheduledAction::RenewCertificates,
                _ => anyhow::bail!("unknown schedule action"),
            }
        };

        let running: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM schedule_runs r JOIN tasks t ON t.id=r.task_id
             WHERE r.schedule_id=?1 AND t.status='running')",
            [id],
            |r| r.get(0),
        )?;
        if running {
            ensure!(minute.is_some(), "schedule is already running");
            return Ok(None);
        }
        if let Some(slot) = minute {
            let taken: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM schedule_runs WHERE schedule_id=?1 AND minute=?2)",
                params![id, slot],
                |r| r.get(0),
            )?;
            if taken {
                return Ok(None);
            }
        }
        let multiple = matches!(operation, ScheduledAction::BackupSet { .. });
        let action = match &operation {
            ScheduledAction::BackupSet {sql:true,..}=>"database.backup",
            ScheduledAction::BackupSet {sql:false,..}=>"website.backup",
            _=>action.as_str(),
        };
        tx.execute(
            "INSERT INTO tasks(action,target,status,created_at) VALUES(?1,?2,'running',?3)",
            params![action, label, now.as_second()],
        )?;
        let task = tx.last_insert_rowid();
        if let Trigger::Manual(_, Some(retry)) = trigger {
            ensure!(multiple,"only backup sets can be retried");
            backup_set::retry(&tx, id, revision, task, retry)?;
        } else if let ScheduledAction::BackupSet { sql:true,instance,.. }=&operation {
            if let Some(selection)=instance {
                selection.snapshot(&tx,task)?;
            } else {
                database_targets::snapshot(&tx,id,task)?;
            }
        } else if multiple {
            site_targets::snapshot(&tx,id,task,&target)?;
        }
        // Clearing the latest task log must never make an earlier run eligible again.
        tx.execute(
            "UPDATE schedule_runs SET superseded=1 WHERE schedule_id=?1 AND task_id=(
                 SELECT max(task_id) FROM schedule_runs WHERE schedule_id=?1)",
            [id],
        )?;
        tx.execute(
            "INSERT INTO schedule_runs(schedule_id,minute,task_id,schedule_revision) VALUES(?1,?2,?3,?4)",
            params![id, minute.unwrap_or(-task), task, revision],
        )?;
        tx.commit()?;
        Ok(Some(ScheduledRun {
            task,
            retain,
            action: operation,
        }))
    })
}

pub(crate) fn run_now(
    state: &AppState,
    id: i64,
    revision: i64,
    retry: Option<BackupRetry>,
) -> Result<i64> {
    launch(state, id, Trigger::Manual(revision, retry))?.context("schedule could not start")
}

fn launch(state: &AppState, id: i64, trigger: Trigger) -> Result<Option<i64>> {
    let Some(ScheduledRun {
        task,
        action,
        retain,
    }) = reserve_run(state, id, trigger)?
    else {
        return Ok(None);
    };
    let state = state.clone();
    tokio::spawn(async move {
        let mut partial = false;
        let result = match action {
            ScheduledAction::Shell(payload) => maintenance::run(&state.layout, id, payload).await,
            ScheduledAction::CleanLogs => {
                let _guard = crate::ops::lock_resource("log-cleanup").await;
                let dir = state.layout.logs_dir().to_path_buf();
                tokio::task::spawn_blocking(move || maintenance::cleanup(&dir, retain))
                    .await
                    .unwrap_or_else(|e| Err(e.into()))
            }
            ScheduledAction::RenewCertificates => crate::acme::orders::renew_due(&state)
                .map(|count| format!("Queued {count} certificate renewal or deployment jobs")),
            ScheduledAction::Http(payload) => {
                http_requests::execute(&state, id, task, payload, &mut partial).await
            }
            ScheduledAction::BackupSet {
                storage,
                sql,
                instance,
            } => {
                backup_set::execute(&state, id, task, storage, retain, sql, instance).await;
                return;
            }
            ScheduledAction::ObjectBackup {
                scope,
                target,
                storage,
                database,
                website_id,
                install_id,
                directory_excludes,
                directory_identity,
                project_revision,
                website_database,
            } => {
                async {
                    let _guard = crate::backups::jobs::wait_for_backup(task).await?;
                    let record = if scope == "directory" {
                        crate::backups::directory::create(
                            &state,
                            &target,
                            storage,
                            crate::backups::BackupTask::Single(task),
                            &directory_excludes,
                            &directory_identity,
                        )
                        .await?
                    } else if scope == "compose" {
                        crate::backups::compose::create(
                            &state,
                            &target,
                            storage,
                            task,
                            &project_revision,
                            true,
                        )
                        .await?
                    } else if scope == "app" {
                        crate::backups::backup_app(
                            &state,
                            &target,
                            install_id,
                            None,
                            &project_revision,
                            storage,
                            crate::backups::BackupTask::Single(task),
                        )
                        .await?
                    } else if scope == "website" {
                        let link = website_database
                            .as_deref()
                            .map(serde_json::from_str::<crate::backups::website::Link>)
                            .transpose()?;
                        crate::backups::backup_website(
                            &state,
                            &target,
                            website_id,
                            None,
                            link.as_ref(),
                            storage,
                            Some(crate::backups::BackupTask::Single(task)),
                        )
                        .await?
                    } else {
                        crate::backups::create_backup(
                            &state,
                            &scope,
                            &target,
                            storage,
                            &database,
                            Some(crate::backups::BackupTask::Single(task)),
                        )
                        .await?
                    };
                    partial = true;
                    let name = record["filename"]
                        .as_str()
                        .context("missing backup filename")?;
                    let upload_error = (record["status"] != "success")
                        .then(|| record["error"].as_str().unwrap_or("upload incomplete"));
                    if let Some(error) = record["resume_error"].as_str() {
                        let upload = upload_error
                            .map(|s| format!("\n[backup partial] {s}"))
                            .unwrap_or_default();
                        anyhow::bail!("{name}\n{error}{upload}");
                    }
                    if let Some(error) = upload_error {
                        anyhow::bail!("{name}: {error}");
                    }
                    let record_id = record["id"].as_i64().context("missing backup ID")?;
                    let removed =
                        crate::backups::retention::after_success(&state, id, record_id, retain)
                            .await?;
                    Ok::<_, anyhow::Error>(format!(
                        "{} {} · pruned {removed}",
                        name,
                        record["remote_path"].as_str().unwrap_or("")
                    ))
                }
                .await
            }
            ScheduledAction::Snapshot => {
                let _guard = crate::ops::lock_resource("backup").await;
                snapshots::backup(state.clone(), id, retain).await
            }
            ScheduledAction::Verify => {
                let _guard = crate::ops::lock_resource("backup").await;
                let s = state.clone();
                tokio::task::spawn_blocking(move || snapshots::verify_latest(&s))
                    .await
                    .unwrap_or_else(|err| Err(err.into()))
            }
        };
        let (status, output) = match result {
            Ok(v) => ("success", v),
            Err(err) if err.is::<crate::tasks::Cancelled>() => ("cancelled", err.to_string()),
            Err(err) if partial => ("partial", err.to_string()),
            Err(err) => ("failed", err.to_string()),
        };
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status=?1,output=output||?2,finished_at=?3 WHERE id=?4 AND status='running'",
                params![status, output, Timestamp::now().as_second(), task],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize task {task}: {err}");
        }
    });
    Ok(Some(task))
}

pub fn start(state: AppState) -> Result<()> {
    if let Err(err) = snapshots::recover_pending_deletions(&state) {
        tracing::error!("snapshot deletion recovery: {err:#}");
    }
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE backup_records SET status='partial',error='Upload interrupted; verify the remote copy' WHERE status='uploading'",
            [],
        )?;
        c.execute(
            "UPDATE schedule_backup_results SET status='partial',detail='Interrupted after creating the local archive'
             WHERE status='running' AND record_id IS NOT NULL AND EXISTS(
                 SELECT 1 FROM tasks t WHERE t.id=schedule_backup_results.task_id AND t.status='interrupted')",
            [],
        )?;
        c.execute(
            "UPDATE backup_records SET restore_state='interrupted',restore_time=?1
             WHERE restore_state='applying'",
            [Timestamp::now().as_second()],
        )?;
        Ok(())
    })?;
    tokio::spawn(async move {
        let mut previous = -1;
        loop {
            let minute = Timestamp::now().as_second() / 60;
            if previous != minute {
                previous = minute;
                let jobs = state.db.with_conn(|c| {
                    let mut stmt = c.prepare("SELECT id FROM schedules WHERE enabled=1")?;
                    let ids = stmt.query_map([], |r| r.get::<_, i64>(0))?;
                    Ok(ids.collect::<rusqlite::Result<Vec<_>>>()?)
                });
                match jobs {
                    Ok(ids) => {
                        for id in ids {
                            if let Err(err) = launch(&state, id, Trigger::Timer(minute)) {
                                tracing::warn!("schedule {id}: {err}");
                            }
                        }
                    }
                    Err(e) => tracing::warn!("read schedules: {e}"),
                }
                // Check smart App Store auto-sync schedule (with backoff & circuit breaker).
                if minute % 60 == 0 {
                    let state = state.clone();
                    tokio::spawn(async move {
                        if let Err(e) = crate::sites::apply::rotate(&state, minute / 1440).await {
                            tracing::warn!("site log rotation: {e:#}");
                        }
                    });
                }
                crate::catalog::sync::maybe_trigger_auto_sync(&state);
                if let Err(err) = crate::docker::image_checks::scheduled(&state, minute) {
                    tracing::warn!("schedule image check: {err}");
                }
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    Ok(())
}
