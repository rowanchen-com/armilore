//! Scheduled jobs: 5-field UTC cron parsing, the per-minute scheduler, and SQLite snapshot
//! backups with checksum and integrity verification.

use crate::{config::random_alnum, state::AppState};
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Datelike, Timelike, Utc};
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
    fn matches(&self, dt: DateTime<Utc>) -> bool {
        let hit = |i: usize, n: u32| self.fields[i] & (1u64 << n) != 0;
        let day = hit(2, dt.day());
        let week = hit(4, dt.weekday().num_days_from_sunday());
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
        let mut at = DateTime::from_timestamp(start, 0)?;
        for _ in 0..(366 * 9) {
            let day = at.date_naive();
            if self.fields[3] & (1u64 << at.month()) != 0 {
                let d = self.fields[2] & (1u64 << at.day()) != 0;
                let w = self.fields[4] & (1u64 << at.weekday().num_days_from_sunday()) != 0;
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
                            let next = day.and_hms_opt(h, m, 0)?.and_utc().timestamp();
                            if next >= start {
                                return Some(next);
                            }
                        }
                    }
                }
            }
            at = day.succ_opt()?.and_hms_opt(0, 0, 0)?.and_utc();
        }
        None
    }
}

pub fn valid_name(name: &str) -> bool {
    name.starts_with("armilore-db-")
        && name.ends_with(".sqlite")
        && name.len() <= 100
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.')
}
fn digest(path: &Path) -> Result<String> {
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
pub fn verify(state: &AppState, name: &str) -> Result<String> {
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
    if let Some(expected) = known {
        ensure!(sha == expected, "backup checksum mismatch");
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let result: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    ensure!(result == "ok", "SQLite integrity check failed");
    let tables:i64=conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('users','settings','websites','tasks')",[],|r|r.get(0))?;
    ensure!(tables == 4, "missing Armilore schema");
    Ok(sha)
}

fn snapshot(state: &AppState, id: i64, retain: i64) -> Result<String> {
    let dir = &state.layout.backup_dir;
    fs::create_dir_all(dir)?;
    ensure!(
        fs::symlink_metadata(dir)?.is_dir(),
        "invalid backup directory"
    );
    let filename = format!(
        "armilore-db-{}-{}.sqlite",
        Utc::now().format("%Y%m%d-%H%M%S"),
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
        let db =
            Connection::open_with_flags(state.layout.db_path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute(
            "VACUUM INTO ?1",
            [temp.to_str().context("invalid backup path")?],
        )?;
        let copy = Connection::open(&temp)?;
        copy.execute_batch(
            "PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM sessions;",
        )?;
        let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        ensure!(check == "ok", "snapshot integrity check failed");
        drop(copy);
        fs::File::open(&temp)?.sync_all()?;
        let hash = digest(&temp)?;
        fs::hard_link(&temp, &dest)?;
        state.db.with_conn(|c|{
   c.execute("INSERT INTO backup_artifacts(name,schedule_id,digest,created_at) VALUES(?1,?2,?3,?4)",params![filename,id,hash,Utc::now().timestamp()])?;
   Ok(())
  })?;
        Ok(filename)
    })();
    let _ = fs::remove_file(&temp);
    let name = result?;
    if id > 0 && retain > 0 {
        let old=state.db.with_conn(|c|{
   let mut stmt=c.prepare("SELECT name,digest FROM backup_artifacts WHERE schedule_id=?1 ORDER BY rowid DESC LIMIT 32 OFFSET ?2")?;
   let rows=stmt.query_map(params![id,retain],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?;
   Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
  })?;
        for (item, expected) in old {
            let file = dir.join(&item);
            if !valid_name(&item) || item == name || digest(&file).ok().as_ref() != Some(&expected)
            {
                continue;
            }
            state.db.with_conn(|c|{
    let active:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND enabled=1 AND retain=?2 AND action='backup')",params![id,retain],|r|r.get(0))?;
    if active{
      fs::remove_file(&file)?;
      c.execute("DELETE FROM backup_artifacts WHERE name=?1",[&item])?;
    }
    Ok(())
   })?;
        }
    }
    Ok(name)
}

pub async fn backup(state: AppState, id: i64, retain: i64) -> Result<String> {
    let lease = lock()?;
    tokio::task::spawn_blocking(move || {
        let _lease = lease;
        snapshot(&state, id, retain)
    })
    .await?
}

pub fn launch(state: &AppState, id: i64, minute: Option<i64>) -> Result<Option<i64>> {
    let now = Utc::now();
    let run=state.db.with_conn(|c|{
  let tx=c.unchecked_transaction()?;
  let (label,action,expression,target,package,enabled,retain,active_from):(String,String,String,String,String,bool,i64,i64)=tx.query_row(
   "SELECT name,action,expression,target,package,enabled,retain,active_from FROM schedules WHERE id=?1",[id],
   |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?)))?;
  ensure!(package.is_empty()&&target.is_empty()&&matches!(action.as_str(),"backup"|"verify"),"edit the old schedule before running it");
  if let Some(slot)=minute{
   if !enabled||active_from>slot||!Cron::parse(&expression)?.matches(DateTime::from_timestamp(slot*60,0).context("invalid schedule time")?){return Ok(None)}
   if tx.query_row("SELECT EXISTS(SELECT 1 FROM schedule_runs WHERE schedule_id=?1 AND minute=?2)",params![id,slot],|r|r.get::<_,bool>(0))?{return Ok(None)}
  }
  tx.execute("INSERT INTO tasks(action,target,status,created_at) VALUES(?1,?2,'running',?3)",params![action,label,now.timestamp()])?;
  let task=tx.last_insert_rowid();
  tx.execute("INSERT INTO schedule_runs(schedule_id,minute,task_id) VALUES(?1,?2,?3)",params![id,minute.unwrap_or(-task),task])?;
  tx.commit()?;
  Ok(Some((task,action,retain)))
 })?;
    let Some((task, action, retain)) = run else {
        return Ok(None);
    };
    let state = state.clone();
    tokio::spawn(async move {
        let result = if action == "backup" {
            backup(state.clone(), id, retain).await
        } else {
            let s = state.clone();
            tokio::task::spawn_blocking(move || -> Result<String> {
                let _lease = lock()?;
                let file: String = s.db.with_conn(|c| {
                    Ok(c.query_row(
                        "SELECT name FROM backup_artifacts ORDER BY rowid DESC LIMIT 1",
                        [],
                        |r| r.get(0),
                    )?)
                })?;
                Ok(format!("{} · SHA-256 {}", file, verify(&s, &file)?))
            })
            .await
            .unwrap_or_else(|err| Err(err.into()))
        };
        let (status, output) = match result {
            Ok(v) => ("success", v),
            Err(err) => ("failed", err.to_string()),
        };
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status=?1,output=?2,finished_at=?3 WHERE id=?4",
                params![status, output, Utc::now().timestamp(), task],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize task {task}: {err}");
        }
    });
    Ok(Some(task))
}

pub fn start(state: AppState) -> Result<()> {
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status='interrupted',finished_at=?1 WHERE status='running'",
            [Utc::now().timestamp()],
        )?;
        Ok(())
    })?;
    tokio::spawn(async move {
        let mut previous = -1;
        loop {
            let minute = Utc::now().timestamp() / 60;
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
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    Ok(())
}
