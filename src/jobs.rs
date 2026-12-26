//! Scheduled jobs: 5-field UTC cron parsing and the per-minute scheduler.
//! SQLite snapshot primitives live in [`snapshots`] so `backup_engine` can use them
//! without creating a module cycle.

pub mod snapshots;

pub use snapshots::{backup, valid_name, verify};
pub(crate) use snapshots::{delete_snapshot, digest, snapshot};

use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use jiff::{Timestamp, civil::DateTime, tz::TimeZone};
use rusqlite::params;
use std::time::Duration;

/// A parsed 5-field cron expression, one bit mask per field. As in Vixie cron, a day
/// matches either the day of month or the day of week when both fields are restricted.
#[derive(Clone)]
pub struct Cron {
    fields: Vec<u64>,
    day_any: bool,
    week_any: bool,
}
fn number(s: &str) -> Result<u32> {
    ensure!(
        !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()),
        "expected a number"
    );
    Ok(s.parse()?)
}
impl Cron {
    pub fn parse(expr: &str) -> Result<Self> {
        ensure!(expr.len() <= 128, "expression too long");
        let fields: Vec<_> = expr.split_whitespace().collect();
        ensure!(fields.len() == 5, "expected five cron fields");
        let mut masks = Vec::new();
        for (idx, (lo, hi)) in [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)]
            .into_iter()
            .enumerate()
        {
            let mut mask = 0u64;
            for token in fields[idx].split(',') {
                let (base, step) = match token.split_once('/') {
                    Some((range, n)) => (range, number(n)?),
                    None => (token, 1),
                };
                ensure!((1..=hi - lo + 1).contains(&step), "invalid cron step");
                let (a, b) = if base == "*" {
                    (lo, hi)
                } else if let Some((x, y)) = base.split_once('-') {
                    (number(x)?, number(y)?)
                } else {
                    let n = number(base)?;
                    (n, if token.contains('/') { hi } else { n })
                };
                ensure!(a >= lo && b <= hi && a <= b, "cron field out of range");
                for n in (a..=b).step_by(step as usize) {
                    mask |= 1u64 << if idx == 4 && n == 7 { 0 } else { n };
                }
            }
            masks.push(mask);
        }
        Ok(Self {
            fields: masks,
            day_any: fields[2] == "*",
            week_any: fields[4] == "*",
        })
    }
    fn matches(&self, dt: DateTime) -> bool {
        let hit = |i: usize, n: i8| self.fields[i] & (1u64 << n) != 0;
        let day = hit(2, dt.day());
        let week = hit(4, dt.weekday().to_sunday_zero_offset());
        hit(0, dt.minute())
            && hit(1, dt.hour())
            && hit(3, dt.month())
            && if self.day_any || self.week_any {
                day && week
            } else {
                day || week
            }
    }
    pub fn next(&self, now: i64) -> Option<i64> {
        let start = now.div_euclid(60) * 60 + 60;
        let mut at = TimeZone::UTC.to_datetime(Timestamp::from_second(start).ok()?);
        for _ in 0..(366 * 9) {
            let day = at.date();
            if self.fields[3] & (1u64 << at.month()) != 0 {
                let d = self.fields[2] & (1u64 << at.day()) != 0;
                let w = self.fields[4] & (1u64 << at.weekday().to_sunday_zero_offset()) != 0;
                if if self.day_any || self.week_any {
                    d && w
                } else {
                    d || w
                } {
                    for h in 0..24 {
                        if self.fields[1] & (1u64 << h) == 0 {
                            continue;
                        }
                        for m in 0..60 {
                            if self.fields[0] & (1u64 << m) == 0 {
                                continue;
                            }
                            let next = TimeZone::UTC
                                .to_timestamp(day.at(h, m, 0, 0))
                                .ok()?
                                .as_second();
                            if next >= start {
                                return Some(next);
                            }
                        }
                    }
                }
            }
            at = day.tomorrow().ok()?.at(0, 0, 0, 0);
        }
        None
    }
}

pub fn launch(state: &AppState, id: i64, minute: Option<i64>) -> Result<Option<i64>> {
    let now = Timestamp::now();
    let run=state.db.with_conn(|c|{
  let tx=c.unchecked_transaction()?;
  let (label,action,expression,target,package,enabled,retain,active_from):(String,String,String,String,String,bool,i64,i64)=tx.query_row(
   "SELECT name,action,expression,target,package,enabled,retain,active_from FROM schedules WHERE id=?1",[id],
   |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?)))?;
  let policy=if action=="object_backup"{
      let (scope,storage,database):(String,i64,String)=tx.query_row("SELECT backup_scope,storage_id,database_name FROM schedules WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
      ensure!(matches!(scope.as_str(),"panel"|"website"|"app"|"database") && !target.is_empty() && storage>=0,"invalid backup policy");
      Some((scope,target,storage,database))
  }else{
      ensure!(package.is_empty()&&target.is_empty()&&matches!(action.as_str(),"backup"|"verify"),"edit the old schedule before running it");
      None
  };
  let running:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM schedule_runs r JOIN tasks t ON t.id=r.task_id WHERE r.schedule_id=?1 AND t.status='running')",[id],|r|r.get(0))?;
  if running {ensure!(minute.is_some(),"schedule is already running");return Ok(None)}
  if let Some(slot)=minute{
   if !enabled||active_from>slot||!Cron::parse(&expression)?.matches(TimeZone::UTC.to_datetime(Timestamp::from_second(slot.checked_mul(60).context("invalid schedule time")?)?)){return Ok(None)}
   if tx.query_row("SELECT EXISTS(SELECT 1 FROM schedule_runs WHERE schedule_id=?1 AND minute=?2)",params![id,slot],|r|r.get::<_,bool>(0))?{return Ok(None)}
  }
  tx.execute("INSERT INTO tasks(action,target,status,created_at) VALUES(?1,?2,'running',?3)",params![action,label,now.as_second()])?;
  let task=tx.last_insert_rowid();
  tx.execute("INSERT INTO schedule_runs(schedule_id,minute,task_id) VALUES(?1,?2,?3)",params![id,minute.unwrap_or(-task),task])?;
  tx.commit()?;
  Ok(Some((task,action,retain,policy)))
 })?;
    let Some((task, action, retain, policy)) = run else {
        return Ok(None);
    };
    let state = state.clone();
    tokio::spawn(async move {
        let result = if let Some((scope, target, storage, database)) = policy {
            let _guard = crate::ops::lock_resource("backup").await;
            async {
                let record = crate::backup_engine::run_scheduled_backup(
                    &state,
                    &scope,
                    &target,
                    storage,
                    &database,
                    Some(task),
                )
                .await?;
                let name = record["filename"]
                    .as_str()
                    .context("missing backup filename")?;
                ensure!(
                    record["status"] == "success",
                    "{name}: {}",
                    record["error"].as_str().unwrap_or("upload incomplete")
                );
                let record_id = record["id"].as_i64().context("missing backup ID")?;
                let removed =
                    crate::backup_engine::retention::after_success(&state, id, record_id, retain)
                        .await?;
                Ok::<_, anyhow::Error>(format!(
                    "{} {} · pruned {removed}",
                    name,
                    record["remote_path"].as_str().unwrap_or("")
                ))
            }
            .await
        } else if action == "backup" {
            backup(state.clone(), id, retain).await
        } else {
            let s = state.clone();
            tokio::task::spawn_blocking(move || -> Result<String> {
                let _lease = snapshots::lock()?;
                let file: String = s.db.with_conn(|c| {
                    Ok(c.query_row(
                        "SELECT name FROM backup_artifacts ORDER BY rowid DESC LIMIT 1",
                        [],
                        |r| r.get(0),
                    )?)
                })?;
                Ok(format!(
                    "{} · SHA-256 {}",
                    file,
                    snapshots::verify_locked(&s, &file)?
                ))
            })
            .await
            .unwrap_or_else(|err| Err(err.into()))
        };
        let (status, output) = match result {
            Ok(v) => ("success", v),
            Err(err) if err.is::<crate::task_recovery::Cancelled>() => {
                ("cancelled", err.to_string())
            }
            Err(err) => ("failed", err.to_string()),
        };
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4 AND status='running'",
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
            "UPDATE backup_records SET restore_state='interrupted',restore_time=?1
             WHERE restore_state='applying'",
            [Timestamp::now().as_second()],
        )?;
        Ok(())
    })?;
    tokio::spawn(async move {
        let mut previous = -1;
        let mut tick_count: u64 = 0;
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
                            if let Err(err) = launch(&state, id, Some(minute)) {
                                tracing::warn!("schedule {id}: {err}");
                            }
                        }
                    }
                    Err(e) => tracing::warn!("read schedules: {e}"),
                }
                // Check smart App Store auto-sync schedule (with backoff & circuit breaker).
                crate::catalog::sync::maybe_trigger_auto_sync(&state);
            }
            // Probe real container/systemd liveness every 30s without blocking scheduler ticks.
            if tick_count.is_multiple_of(6) {
                let probe_state = state.clone();
                tokio::spawn(async move {
                    crate::catalog::probe::probe_all_installed(&probe_state).await;
                });
            }
            tick_count = tick_count.wrapping_add(1);
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    Ok(())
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
