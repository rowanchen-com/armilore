//! Container batches are serialized by the same Docker task lock as single actions.
mod report;
mod updates;
pub(crate) use report::batch_results;
pub(super) use updates::{Member, Update};

use super::{Action, run};
use crate::db::Database;
use anyhow::{Result, ensure};
use std::fmt::Write;

pub(crate) fn replacement_batch(action: &str) -> bool {
    matches!(
        action,
        "batch.replace" | "batch.container.finish" | "batch.container.rollback"
    )
}

fn publish_batch(db: &Database, task: i64, report: &str) -> Result<()> {
    db.with_conn(|c| {
        let updated = c.execute(
            "UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",
            rusqlite::params![report, task],
        )?;
        ensure!(updated == 1, "batch task is no longer running");
        Ok(())
    })
}

impl Action {
    pub(super) fn validate_batch(&self) -> Result<&'static str> {
        let op = match self.action.as_str() {
            "batch.start" => "start",
            "batch.stop" => "stop",
            "batch.restart" => "restart",
            "batch.pause" => "pause",
            "batch.unpause" => "unpause",
            "batch.kill" => "kill",
            "batch.remove" => "container.remove",
            "batch.replace" => "container.replace",
            "batch.container.finish" => "container.finish",
            "batch.container.rollback" => "container.rollback",
            _ => anyhow::bail!("unsupported container batch action"),
        };
        ensure!(
            self.target == "containers" && self.confirm == self.action,
            "invalid batch"
        );
        self.validate_targets()?;
        if replacement_batch(&self.action) {
            self.validate_updates(op)?;
        }
        Ok(op)
    }

    pub(crate) async fn execute_batch(
        &self,
        db: &Database,
        task: i64,
        layout: &crate::config::Layout,
    ) -> Result<String> {
        self.run_batch(db, task, |op, id| async move {
            if let Err(e) = super::replacement::guard(layout, &id).await {
                return Ok(Some(e.to_string()));
            }
            perform_container(op, id).await
        })
        .await
    }

    // A rejected item can be retried separately. Losing contact or authority
    // stops dispatch entirely; the last in-flight operation may have finished.
    pub(crate) async fn run_batch<F, Fut>(
        &self,
        db: &Database,
        task: i64,
        perform: F,
    ) -> Result<String>
    where
        F: FnMut(&'static str, String) -> Fut,
        Fut: std::future::Future<Output = Result<Option<String>>>,
    {
        let op = self.validate_batch()?;
        ensure!(
            !replacement_batch(&self.action),
            "replacement requires a reviewed plan"
        );
        self.run_targets(
            op,
            Some(task),
            |report| publish_batch(db, task, report),
            perform,
        )
        .await
    }

    pub(super) async fn run_targets<F, Fut>(
        &self,
        op: &'static str,
        task: Option<i64>,
        publish: impl Fn(&str) -> Result<()>,
        mut perform: F,
    ) -> Result<String>
    where
        F: FnMut(&'static str, String) -> Fut,
        Fut: std::future::Future<Output = Result<Option<String>>>,
    {
        // An agent executes a service command in a single RPC. Leave enough
        // time to finish the current CLI call and report undispatched IDs.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(800);
        let mut report = String::new();
        let mut failed = false;
        for (i, id) in self.targets.iter().enumerate() {
            let cancelled = task.is_some_and(|id| crate::tasks::flags(id).1);
            if cancelled || (task.is_none() && std::time::Instant::now() >= deadline) {
                for target in &self.targets[i..] {
                    writeln!(report, "[pending] {target}")?;
                }
                ensure!(cancelled, "{report}remote service operation timed out");
                return Err(anyhow::Error::new(crate::tasks::Cancelled).context(report));
            }
            // Never force removal, even if a stopped container has started since selection.
            match perform(op, id.clone()).await {
                Ok(None) => writeln!(report, "[ok] {id}")?,
                Err(e) => {
                    for target in &self.targets[i + 1..] {
                        writeln!(report, "[pending] {target}")?;
                    }
                    return Err(e.context(format!("{report}[unverified] {id}")));
                }
                Ok(Some(error)) => {
                    failed = true;
                    let reason = error.split_whitespace().collect::<Vec<_>>().join(" ");
                    writeln!(
                        report,
                        "[failed] {id} {}",
                        reason.chars().take(1024).collect::<String>()
                    )?;
                }
            }
            let progress = (i + 1) * 100 / self.targets.len();
            let _ = writeln!(report, "[progress] {progress}");
            if i + 1 < self.targets.len() {
                publish(&report)?;
            }
        }
        ensure!(!failed, "{report}");
        Ok(report)
    }
}

pub(super) async fn perform_container(action: &'static str, id: String) -> Result<Option<String>> {
    let op = if action == "container.remove" {
        "rm"
    } else {
        action
    };
    let timeout = match op {
        "stop" | "restart" => super::STOP_REQUEST_SECONDS,
        _ => 90,
    };
    match run(&["container", op, &id], timeout, 4096).await {
        Ok(_) => Ok(None),
        Err(e) if e.to_string().starts_with("Docker timeout") => Err(e),
        Err(e) if e.to_string().starts_with("Docker ") => Ok(Some(e.to_string())),
        Err(e) => Err(e),
    }
}
