//! Process a frozen selection with a separately restorable archive for each site or database.
pub(crate) mod manual;

use super::database_targets::InstanceSelection;
use crate::{
    backups::{self, website::Link},
    state::AppState,
    tasks::Control,
};
use anyhow::{Context, Result, ensure};
use futures_util::FutureExt;
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};

struct Item {
    website: i64,
    linked: Option<String>,
    revision: i64,
    target: String,
    database: String,
    id: i64,
    failed: bool,
}

enum Origin {
    Scheduled {
        schedule: i64,
        retain: i64,
        instance: Option<Box<InstanceSelection>>,
    },
    Manual {
        actor: String,
        ip: String,
        plan: Box<manual::Plan>,
    },
}

struct Job<'a> {
    state: &'a AppState,
    origin: Origin,
    task: i64,
    storage: i64,
    sql: bool,
}

impl Job<'_> {
    async fn copy(&self, item: &Item) -> Result<String> {
        if let Origin::Manual { plan, .. } = &self.origin {
            // The backup lock also serializes edits to destinations and saved profiles.
            self.state.db.with_conn(|c| plan.verify(c))?;
            ensure!(
                plan.accepts(&item.target, self.sql),
                "backup source changed"
            );
        }
        let owner = Some(backups::BackupTask::Batch {
            task_id: self.task,
            item_id: item.id,
            revision: item.revision,
        });
        let record = if self.sql {
            ensure!(
                item.website == 0 && !item.database.is_empty() && item.linked.is_none(),
                "missing database selection"
            );
            let source = match &self.origin {
                Origin::Manual { plan, .. } => {
                    Some(plan.source.as_ref().context("missing SQL selection")?)
                }
                Origin::Scheduled {
                    instance: Some(selection),
                    ..
                } => {
                    ensure!(
                        selection.accepts(&item.target, &item.database),
                        "unsupported or changed database selection"
                    );
                    Some(&selection.source)
                }
                Origin::Scheduled { instance: None, .. } => None,
            };
            backups::backup_database_item(
                self.state,
                &item.target,
                self.storage,
                &item.database,
                owner,
                source,
            )
            .await?
        } else {
            ensure!(
                item.website > 0 && item.revision >= 0,
                "selected website was removed or has no document root"
            );
            let linked = item
                .linked
                .as_deref()
                .map(serde_json::from_str::<Link>)
                .transpose()?;
            backups::backup_website(
                self.state,
                &item.target,
                item.website,
                None,
                linked.as_ref(),
                self.storage,
                owner,
            )
            .await?
        };
        let id = record["id"].as_i64().context("missing backup ID")?;
        ensure!(
            record["status"] == "success",
            "{}",
            record["error"].as_str().unwrap_or("upload incomplete")
        );
        let mut detail = record["filename"].as_str().unwrap_or_default().to_owned();
        if let Origin::Scheduled {
            schedule, retain, ..
        } = &self.origin
        {
            let pruned =
                backups::retention::after_success(self.state, *schedule, id, *retain).await?;
            if pruned > 0 {
                detail.push_str(&format!(" · pruned {pruned}"));
            }
        }
        Ok(format!("#{id} · {detail}"))
    }

    async fn run(&self) -> Result<&'static str> {
        let mut control = Control::register(self.task)?;
        if self.sql
            && let Origin::Scheduled { instance, .. } = &self.origin
            && !super::database_targets::expand(
                self.state,
                self.task,
                &mut control,
                instance.as_deref(),
            )
            .await?
        {
            return Ok("cancelled");
        }
        let items = self.state.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT website_id,revision,target,database_name,id,status='failed',website_database FROM schedule_backup_results
                WHERE task_id=?1 ORDER BY id",
            )?;
            let entries = stmt.query_map([self.task], |r| {
                Ok(Item {
                    website: r.get(0)?,
                    revision: r.get(1)?,
                    target: r.get(2)?,
                    database: r.get(3)?,
                    id: r.get(4)?,
                    failed: r.get(5)?,
                    linked: r.get(6)?,
                })
            })?;
            Ok(entries.collect::<rusqlite::Result<Vec<_>>>()?)
        })?;
        let total = items.len();
        ensure!(total > 0, "no objects in the backup selection");
        // Failed inventory lookups already have a terminal result, regardless of row order.
        let resolved = items.iter().filter(|item| item.failed).count();
        self.state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                params![
                    self.task,
                    format!("[progress] {}\n", resolved * 100 / total)
                ],
            )?;
            Ok(())
        })?;
        let mut complete = 0;
        let mut partial = false;
        for (offset, item) in items.iter().filter(|item| !item.failed).enumerate() {
            let position = resolved + offset + 1;
            let label = if self.sql {
                format!(
                    "{} / {}",
                    item.target,
                    item.database.replace(char::is_control, " ")
                )
            } else {
                item.target.clone()
            };
            let guard = tokio::select! {
                biased;
                _ = control.requested() => return Ok("cancelled"),
                lock = crate::ops::lock_resource("backup") => lock,
            };
            self.state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                ensure!(
                    tx.execute(
                        "UPDATE schedule_backup_results SET status='running'
                     WHERE task_id=?1 AND id=?2 AND status='pending'",
                        params![self.task, item.id]
                    )? == 1,
                    "backup run changed"
                );
                ensure!(
                    tx.execute(
                        "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                        params![self.task, format!("[{position}/{total}] {label}\n")]
                    )? == 1,
                    "task interrupted"
                );
                tx.commit()?;
                Ok(())
            })?;
            // Keep the cancellation boundary outside the archive, upload and retention transaction.
            let result = self.copy(item).await;
            drop(guard);
            let (ok, detail) = match result {
                Ok(detail) => (true, detail),
                Err(error) => (
                    false,
                    format!("{error:#}")
                        .replace(['\r', '\n'], " ")
                        .chars()
                        .take(1500)
                        .collect(),
                ),
            };
            let status = self.state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                let status: String = tx.query_row(
                    "UPDATE schedule_backup_results SET detail=?3,status=CASE
                       WHEN ?4 THEN 'success' WHEN record_id IS NOT NULL THEN 'partial' ELSE 'failed' END
                     WHERE task_id=?1 AND id=?2 AND status='running' RETURNING status",
                    params![self.task, item.id, detail, ok],
                    |row| row.get(0),
                )?;
                let output = format!(
                    "[{status}] {label} · {detail}\n[progress] {}\n",
                    position * 100 / total
                );
                ensure!(tx.execute("UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                    params![self.task,output])?==1,"task interrupted");
                tx.commit()?;
                Ok(status)
            })?;
            if ok {
                complete += 1;
            }
            partial |= status == "partial";
            let (actor, ip) = match &self.origin {
                Origin::Scheduled { .. } => ("scheduler", ""),
                Origin::Manual { actor, ip, .. } => (actor.as_str(), ip.as_str()),
            };
            self.state.db.log_operation(
                "backup",
                if self.sql {
                    "database.backup"
                } else {
                    "website.backup"
                },
                &label,
                actor,
                ip,
                &status,
            );
        }
        Ok(if complete == total {
            "success"
        } else if partial || complete > 0 {
            "partial"
        } else {
            "failed"
        })
    }
}

pub(super) async fn execute(
    state: &AppState,
    schedule: i64,
    task: i64,
    storage: i64,
    retain: i64,
    sql: bool,
    instance: Option<Box<InstanceSelection>>,
) {
    Job {
        state,
        origin: Origin::Scheduled {
            schedule,
            retain,
            instance,
        },
        task,
        storage,
        sql,
    }
    .finish()
    .await;
}

impl Job<'_> {
    async fn finish(&self) {
        let state = self.state;
        let task = self.task;
        let (status, detail) = match std::panic::AssertUnwindSafe(self.run())
            .catch_unwind()
            .await
        {
            Ok(Ok(status)) => (status, String::new()),
            Ok(Err(err)) => ("failed", format!("[failed] {err:#}\n")),
            Err(_) => (
                "failed",
                "[failed] backup worker stopped unexpectedly\n".to_string(),
            ),
        };
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status=?2,output=output||?3,finished_at=unixepoch()
             WHERE id=?1 AND status='running'",
                params![task, status, detail],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize backup set #{task}: {err}");
        }
    }
}

/// Only repeat failed or unstarted items from the most recent, unchanged policy.
/// Copy the frozen names. In particular, never re-expand an "all databases" marker here.
pub(super) fn retry(
    c: &Connection,
    schedule: i64,
    revision: i64,
    task: i64,
    previous: super::BackupRetry,
) -> Result<()> {
    let ids = retry_candidates(c, schedule, revision, previous.task_id)?;
    ensure!(
        !ids.is_empty()
            && ids.len() == previous.count
            && retry_selection(&ids) == previous.selection,
        "retry selection or backup policy changed"
    );
    if schedule == 0 {
        let changed = c.execute(
            "UPDATE manual_backup_sets SET retried_by=?1 WHERE task_id=?2 AND retried_by IS NULL",
            params![task, previous.task_id],
        )?;
        ensure!(
            changed == 1,
            "manual backup selection has already been retried"
        );
    }
    let selection = serde_json::to_string(&ids)?;
    let count = c.execute(
        "INSERT INTO schedule_backup_results(task_id,website_id,revision,target,database_name,website_database)
         SELECT ?1,website_id,revision,target,database_name,website_database FROM schedule_backup_results
         WHERE task_id=?2 AND id IN (SELECT value FROM json_each(?3))",
        params![task, previous.task_id, selection],
    )?;
    ensure!(count == previous.count, "retry selection changed");
    c.execute(
        "UPDATE schedule_backup_results SET retried_by=?1
         WHERE task_id=?2 AND id IN (SELECT value FROM json_each(?3))",
        params![task, previous.task_id, selection],
    )?;
    Ok(())
}

/// Counts alone cannot distinguish two different subsets of the same size.
pub(crate) fn retry_selection(ids: &[i64]) -> String {
    let mut digest = Sha256::new();
    for id in ids {
        digest.update(id.to_be_bytes());
    }
    hex::encode(digest.finalize())
}

pub(crate) fn retry_candidates(
    c: &Connection,
    schedule: i64,
    revision: i64,
    task: i64,
) -> Result<Vec<i64>> {
    let manual = if schedule == 0 {
        let Some(plan) = manual::Plan::load(c, task)? else {
            return Ok(Vec::new());
        };
        if plan.verify(c).is_err() {
            return Ok(Vec::new());
        }
        Some(plan)
    } else {
        None
    };
    let instance = InstanceSelection::load(c, schedule)?;
    if let Some(selection) = &instance
        && selection.source.verify(c).is_err()
    {
        return Ok(Vec::new());
    }
    let mut stmt = c.prepare(
        "SELECT x.id,x.database_name,p.engine,x.website_id,x.website_database,
                coalesce(s.include_site_databases,m.include_site_databases,0),x.target
         FROM tasks t
         LEFT JOIN schedule_runs r ON t.id=r.task_id
         LEFT JOIN schedules s ON s.id=r.schedule_id AND s.revision=r.schedule_revision
         LEFT JOIN manual_backup_sets m ON m.task_id=t.id
         JOIN schedule_backup_results x ON x.task_id=t.id
         LEFT JOIN database_profiles p ON t.action='database.backup' AND p.name=x.target
         WHERE t.id=?2 AND (
                (?1>0 AND s.id=?1 AND r.schedule_revision=?3 AND r.superseded=0)
             OR (?1=0 AND m.task_id IS NOT NULL AND m.retried_by IS NULL))
           AND t.status IN ('failed','partial','cancelled','interrupted')
           AND x.status IN ('failed','pending') AND x.record_id IS NULL AND x.retried_by IS NULL
           AND ((t.action='website.backup' AND EXISTS(
               SELECT 1 FROM websites w WHERE w.id=x.website_id AND w.revision=x.revision
                   AND w.primary_domain=x.target AND w.site_type IN ('static','php')))
            OR (t.action='database.backup' AND x.database_name<>'' AND (m.sql_profile IS NOT NULL OR s.instance_database IS NOT NULL OR EXISTS(
               SELECT 1 FROM schedule_database_targets d WHERE d.schedule_id=s.id
                   AND d.profile=x.target AND d.database_name IN ('',x.database_name)))))
         ORDER BY x.id",
    )?;
    let mut rows = stmt.query(params![schedule, task, revision])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        let website: i64 = row.get(3)?;
        if let Some(plan) = &manual
            && !plan.accepts(&row.get::<_, String>(6)?, website == 0)
        {
            continue;
        }
        if website > 0 && row.get::<_, bool>(5)? {
            let frozen = row.get::<_, Option<String>>(4)?;
            let Ok(current) = Link::current(c, website) else {
                continue;
            };
            if current.as_ref().map(serde_json::to_string).transpose()? != frozen {
                continue;
            }
        }
        let database: String = row.get(1)?;
        if !database.is_empty() {
            if let Some(plan) = &manual {
                if plan
                    .source
                    .as_ref()
                    .is_some_and(|db| db.database(&database).is_ok())
                {
                    ids.push(row.get(0)?);
                }
                continue;
            }
            if let Some(selection) = &instance {
                if selection.accepts(&row.get::<_, String>(6)?, &database) {
                    ids.push(row.get(0)?);
                }
                continue;
            }
            let Some(engine) = row.get::<_, Option<String>>(2)? else {
                continue;
            };
            // Dynamic discovery also reports names unsupported by our SQL clients.
            // Replaying the same request could never fix those names.
            if !crate::databases::application_database(&engine, &database)
                || crate::databases::validate_database(&engine, &database).is_err()
            {
                continue;
            }
        }
        ids.push(row.get(0)?);
    }
    Ok(ids)
}
