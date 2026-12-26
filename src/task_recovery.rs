//! Task crash recovery and checkpoint ledger: reconciles orphaned `running` tasks after
//! an unexpected panel crash/reboot and exposes retry/cancel helpers.

use crate::db::Database;
use anyhow::{Result, ensure};
use chrono::Utc;
use rusqlite::params;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tokio::sync::oneshot;

struct Entry {
    signal: Option<oneshot::Sender<()>>,
    actor: Option<String>,
}
static LIVE: LazyLock<Mutex<HashMap<i64, Entry>>> = LazyLock::new(Default::default);

/// Only the live owner of a process can acknowledge cancellation. Keep the
/// database row running until the worker has stopped and released its pipes.
pub struct Control {
    id: i64,
    rx: oneshot::Receiver<()>,
}
impl Control {
    pub fn register(id: i64) -> Self {
        let (signal, rx) = oneshot::channel();
        LIVE.lock().unwrap_or_else(|e| e.into_inner()).insert(
            id,
            Entry {
                signal: Some(signal),
                actor: None,
            },
        );
        Self { id, rx }
    }
    pub async fn requested(&mut self) {
        let _ = (&mut self.rx).await;
    }
    pub fn close(&self) -> Option<String> {
        LIVE.lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id)
            .and_then(|entry| entry.actor)
    }
}
impl Drop for Control {
    fn drop(&mut self) {
        self.close();
    }
}
#[derive(Debug)]
pub(crate) struct Cancelled;
impl std::fmt::Display for Cancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "process stopped by administrator; verify state before retrying"
        )
    }
}
impl std::error::Error for Cancelled {}

tokio::task_local! {pub(crate) static DOCKER_TASK:i64;}

pub(crate) async fn stop_owned(child: &mut tokio::process::Child) -> Result<()> {
    let Some(pid) = child.id() else {
        anyhow::bail!("process already exited")
    };
    #[cfg(target_os = "linux")]
    {
        ensure!(pid > 1 && pid <= i32::MAX as u32, "invalid process group");
        // Only this worker waits on the process. The unreaped group leader
        // reserves the identifier until after the final signal.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGTERM);
        }
        tokio::time::sleep(std::time::Duration::from_millis(650)).await;
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        child.start_kill()?;
    }
    child.wait().await?;
    Ok(())
}

pub(crate) fn wait_export(
    child: &mut std::process::Child,
    task: Option<i64>,
) -> Result<std::process::ExitStatus> {
    let Some(task) = task else {
        return Ok(child.wait()?);
    };
    let mut control = Control::register(task);
    loop {
        if let Some(exit) = child.try_wait()? {
            return Ok(exit);
        }
        if control.rx.try_recv().is_ok() {
            #[cfg(target_os = "linux")]
            {
                let pid = child.id();
                ensure!(pid > 1 && pid <= i32::MAX as u32, "invalid process group");
                // The export has its own process group. Do not signal the database server.
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGTERM);
                }
                std::thread::sleep(std::time::Duration::from_millis(400));
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            #[cfg(not(target_os = "linux"))]
            child.kill()?;
            child.wait()?;
            return Err(Cancelled.into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

pub fn flags(id: i64) -> (bool, bool) {
    LIVE.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .map(|e| (e.signal.is_some(), e.actor.is_some()))
        .unwrap_or_default()
}

pub fn request_cancel(id: i64, actor: &str) -> Result<()> {
    let mut map = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    let entry = map
        .get_mut(&id)
        .ok_or_else(|| anyhow::anyhow!("task has no active cancellable process"))?;
    if let Some(signal) = entry.signal.take() {
        signal
            .send(())
            .map_err(|_| anyhow::anyhow!("task already finished"))?;
        entry.actor = Some(actor.to_owned());
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Replay {
    pub instance: i64,
    pub package: String,
    pub name: String,
    pub version: String,
    pub deployment: String,
    pub action: String,
    pub request: serde_json::Value,
    pub release: String,
}

pub fn store_replay(
    tx: &rusqlite::Transaction<'_>,
    id: i64,
    parent: Option<i64>,
    replay: &Replay,
) -> Result<()> {
    let mut count = 0i64;
    let mut limit = 3i64;
    if let Some(previous) = parent {
        let (data,n,cap):(String,i64,i64)=tx.query_row(
            "SELECT p.payload_json,p.retry_count,p.max_retries FROM task_checkpoints p JOIN tasks t ON t.id=p.task_id
             WHERE p.task_id=?1 AND p.recoverable=1 AND p.retried_by=0 AND p.retry_count<p.max_retries
             AND t.status IN ('failed','interrupted','cancelled')",[previous],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        ensure!(
            serde_json::from_str::<serde_json::Value>(&data)? == serde_json::to_value(replay)?,
            "target, release or parameters changed; submit a new action"
        );
        ensure!(tx.execute("UPDATE task_checkpoints SET retried_by=?1,updated_at=?2 WHERE task_id=?3 AND retried_by=0",
            params![id,Utc::now().timestamp(),previous])?==1,"already retried");
        count = n + 1;
        limit = cap;
    }
    tx.execute("INSERT INTO task_checkpoints(task_id,payload_json,retry_count,max_retries,recoverable,updated_at)
        VALUES(?1,?2,?3,?4,1,?5)",params![id,serde_json::to_string(replay)?,count,limit,Utc::now().timestamp()])?;
    Ok(())
}

pub fn replay(db: &Database, id: i64) -> Result<Replay> {
    db.with_conn(|c| {
        let raw: String = c.query_row(
            "SELECT p.payload_json FROM task_checkpoints p JOIN tasks t ON t.id=p.task_id
           WHERE t.id=?1 AND t.status IN ('failed','interrupted','cancelled')
             AND p.recoverable=1 AND p.retried_by=0 AND p.retry_count<p.max_retries",
            [id],
            |r| r.get(0),
        )?;
        Ok(serde_json::from_str(&raw)?)
    })
}

/// Marks any task left in `'running'` state before this panel process started as
/// `'interrupted'` and records a checkpoint row so administrators can inspect or retry it.
pub fn reconcile_interrupted_tasks(db: &Database) -> Result<usize> {
    let now = Utc::now().timestamp();
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let mut stmt = tx.prepare("SELECT id, package, action, target FROM tasks WHERE status = 'running'")?;
        let orphaned: Vec<(i64, String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);

        for (id, pkg, action, target) in &orphaned {
            let recoverable = i64::from(matches!(
                action.as_str(),
                "start" | "stop" | "restart" | "reload" | "upgrade" | "backup"
            ));
            let payload = serde_json::json!({
                "package": pkg,
                "action": action,
                "target": target
            })
            .to_string();
            tx.execute(
                "UPDATE tasks
                 SET status = 'interrupted',
                     output = output || char(10) || '[armilore] task interrupted by panel restart; check the resource before retrying.',
                     finished_at = ?2
                 WHERE id = ?1 AND status = 'running'",
                params![id, now],
            )?;
            tx.execute(
                "INSERT INTO task_checkpoints (task_id, payload_json, retry_count, max_retries, recoverable, updated_at)
                 VALUES (?1, ?2, 0, 3, ?3, ?4)
                 ON CONFLICT(task_id) DO UPDATE SET updated_at = excluded.updated_at",
                params![id, payload, recoverable, now],
            )?;
        }
        tx.commit()?;
        Ok(orphaned.len())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconciles_orphaned_running_tasks_on_startup() {
        let dir = std::env::temp_dir().join(format!(
            "armilore-taskrec-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("panel.db")).unwrap();

        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (package, action, target, status, output, created_at)
                 VALUES ('nginx', 'restart', 'nginx', 'running', 'restarting...', 100)",
                [],
            )?;
            c.execute(
                "INSERT INTO tasks (package, action, target, status, output, created_at, finished_at)
                 VALUES ('redis', 'start', 'redis', 'success', 'ok', 100, 102)",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let count = reconcile_interrupted_tasks(&db).unwrap();
        assert_eq!(count, 1);

        let (status, out): (String, String) = db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT status, output FROM tasks WHERE package = 'nginx'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!(status, "interrupted");
        assert!(out.contains("interrupted by panel restart"));

        let cp_recoverable: i64 = db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT recoverable FROM task_checkpoints LIMIT 1",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(cp_recoverable, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_signal_and_replay_retry_limits_are_enforced() {
        let mut ctrl = Control::register(99101);
        assert_eq!(flags(99101), (true, false));
        request_cancel(99101, "admin").unwrap();
        assert_eq!(flags(99101), (false, true));
        ctrl.requested().await;
        assert_eq!(ctrl.close().as_deref(), Some("admin"));
        assert_eq!(flags(99101), (false, false));

        let dir = std::env::temp_dir().join(format!(
            "armilore-replay-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("panel.db")).unwrap();

        let make_replay = |ver: &str| Replay {
            instance: 7,
            package: "nginx".into(),
            name: "nginx".into(),
            version: ver.into(),
            deployment: "standalone".into(),
            action: "upgrade".into(),
            request: serde_json::json!({ "version": ver }),
            release: "sha256:abc".into(),
        };

        db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO tasks (id, package, action, target, status, output, created_at)
                 VALUES (10, 'nginx', 'upgrade', 'nginx', 'failed', 'err', 100),
                        (11, 'nginx', 'upgrade', 'nginx', 'failed', 'err', 101),
                        (12, 'nginx', 'upgrade', 'nginx', 'failed', 'err', 102),
                        (13, 'nginx', 'upgrade', 'nginx', 'failed', 'err', 103),
                        (14, 'nginx', 'upgrade', 'nginx', 'failed', 'err', 104)",
                [],
            )?;
            store_replay(&tx, 10, None, &make_replay("1.27"))?;
            // Reject parameter drift during replay.
            assert!(store_replay(&tx, 11, Some(10), &make_replay("1.28")).is_err());
            // Valid retry chain up to max_retries = 3 (counts 0 -> 1 -> 2 -> 3).
            store_replay(&tx, 11, Some(10), &make_replay("1.27"))?;
            // Parent #10 already retried by #11 -> second retry must fail.
            assert!(store_replay(&tx, 12, Some(10), &make_replay("1.27")).is_err());
            store_replay(&tx, 12, Some(11), &make_replay("1.27"))?;
            store_replay(&tx, 13, Some(12), &make_replay("1.27"))?;
            // #13 reached retry_count = 3 == max_retries -> must fail.
            assert!(store_replay(&tx, 14, Some(13), &make_replay("1.27")).is_err());
            tx.commit()?;
            Ok(())
        })
        .unwrap();

        assert!(replay(&db, 10).is_err());
        assert!(replay(&db, 13).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
