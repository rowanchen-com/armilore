//! The global backup lock admits one standalone copy at a time. Keep its
//! restart intent across panel crashes, never across panel snapshot restores.
use super::{Plan, standalone};
use crate::ops::bounded_output;
use crate::{ops, state::AppState};
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::process::Command;

const KEY: &str = "project_backup_resume";
const STOP_WINDOW: i64 = 105;

#[derive(Serialize, Deserialize)]
struct Pending {
    task: i64,
    install: i64,
    package: String,
    revision: String,
    container_id: String,
    started_at: String,
    requested_at: i64,
}

pub(super) fn arm(state: &AppState, plan: &Plan, task: i64) -> Result<()> {
    let pending = Pending {
        task,
        install: plan.cfg.install_id,
        package: plan.cfg.id.clone(),
        revision: plan.project_revision.clone(),
        container_id: plan.original.container_id.clone(),
        started_at: plan.original.started_at.clone(),
        requested_at: Timestamp::now().as_second(),
    };
    state.db.with_conn(|c| {
        let changed=c.execute(
            "INSERT INTO settings(key,value,updated_at)
             SELECT ?1,?2,unixepoch() WHERE EXISTS(SELECT 1 FROM tasks WHERE id=?3 AND status='running')",
            params![KEY,serde_json::to_string(&pending)?,task],
        )?;
        ensure!(changed==1,"backup no longer running");
        Ok(())
    })
}

pub(super) fn forget(state: &AppState, task: i64) -> Result<()> {
    state.db.with_conn(|c| {
        c.execute(
            "DELETE FROM settings WHERE key=?1 AND json_extract(value,'$.task')=?2",
            params![KEY, task],
        )?;
        Ok(())
    })
}

impl Pending {
    async fn recover(&self, state: &AppState) -> Result<String> {
        let age = Timestamp::now()
            .as_second()
            .saturating_sub(self.requested_at);
        ensure!(
            (0..=86400).contains(&age),
            "expired stop request; check the application manually"
        );
        // The daemon can still be stopping the service when the panel restarts.
        // Wait on this immutable ID only, without blocking the HTTP listener.
        let mut cmd = Command::new("docker");
        cmd.args([
            "container",
            "inspect",
            "--format",
            "{{.State.Status}}|{{.State.StartedAt}}|{{.State.FinishedAt}}",
            &self.container_id,
        ]);
        let deadline = tokio::time::Instant::now()
            + Duration::from_secs(STOP_WINDOW.saturating_sub(age).max(0) as u64);
        let mut retries = 0;
        loop {
            let row = match bounded_output(&mut cmd, 4).await {
                Ok(row) => row,
                Err(_) if retries < 4 => {
                    retries += 1;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    continue;
                }
                Err(err) => {
                    return Err(err.context("could not inspect the interrupted backup container"));
                }
            };
            let cols: Vec<_> = row.split('|').collect();
            let [status, started, finished] = cols.as_slice() else {
                anyhow::bail!("invalid container state")
            };
            if *status == "running" {
                if *started != self.started_at || tokio::time::Instant::now() >= deadline {
                    return Ok(self.container_id[..12].to_string());
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
                continue;
            }
            ensure!(
                *status == "exited" && *started == self.started_at,
                "container changed after stop request"
            );
            let stopped = finished.parse::<Timestamp>()?.as_second();
            ensure!(
                (0..=STOP_WINDOW).contains(&stopped.saturating_sub(self.requested_at)),
                "container stopped outside the backup window"
            );
            break;
        }
        let mut plan = standalone(state, self.install).await?;
        ensure!(
            plan.cfg.id == self.package
                && plan.project_revision == self.revision
                && plan.original.container_id == self.container_id
                && plan.original.started_at == self.started_at
                && plan.original.status == "exited",
            "deployment changed after stop request"
        );
        plan.stopping = true;
        plan.recover(state, false).await?;
        plan.observed(state, "running")?;
        Ok(plan.container)
    }
}

// Called before accepting requests or starting the scheduler. Acquire locks
// here, so a competing operation cannot overtake recovery when it is spawned.
pub(crate) async fn resume_interrupted(state: &AppState) -> Result<()> {
    let Some(raw) = state.db.get_setting(KEY)? else {
        return Ok(());
    };
    let pending: Pending = serde_json::from_str(&raw)?;
    let task = pending.task;
    let status: String = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT COALESCE((SELECT status FROM tasks WHERE id=?1),'')",
            [task],
            |r| r.get(0),
        )?)
    })?;
    ensure!(
        status != "running",
        "could not reconcile interrupted backup #{task}"
    );
    if status != "interrupted" {
        return forget(state, task);
    }
    ensure!(
        pending.container_id.len() == 64
            && pending.container_id.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid recovery container"
    );
    let backup = ops::lock_resource("backup").await;
    let app = ops::lock_resource(&format!("app:{}", pending.package)).await;
    let checkout = crate::catalog::checkout_lock().read().await;
    let docker = ops::lock_resource("docker").await;
    let state = state.clone();
    tokio::spawn(async move {
        let _guards = (backup, app, checkout, docker);
        let line = match pending.recover(&state).await {
            Ok(name) => format!("\n[backup resumed] {name}\n"),
            Err(err) => {
                tracing::error!("could not resume container for backup #{task}: {err:#}");
                format!("\n[backup resume_failed] {err:#}\n")
            }
        };
        let saved = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='interrupted'",
                params![task, line],
            )?;
            tx.execute(
                "DELETE FROM settings WHERE key=?1 AND value=?2",
                params![KEY, raw],
            )?;
            tx.commit()?;
            Ok(())
        });
        if let Err(err) = saved {
            tracing::error!("record interrupted backup recovery #{task}: {err:#}");
        }
    });
    Ok(())
}
