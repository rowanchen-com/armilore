//! Background extraction shares the host's file output budget with packing and downloads.
use super::extract::Plan;
use crate::{
    files,
    state::AppState,
    tasks::{Cancelled, Control, flags},
};
use anyhow::{Result, ensure};
use rusqlite::params;
use serde::Deserialize;
use std::io::ErrorKind;

const ACTION: &str = "files.extract";

#[derive(Deserialize)]
pub(crate) struct Extraction {
    path: String,
    revision: String,
    dir: String,
    folder: Option<String>,
}

#[derive(Default)]
pub(super) struct Monitor {
    active: Option<(i64, Control)>,
}

impl Monitor {
    pub(super) fn check(&self) -> Result<()> {
        ensure!(
            !self.active.as_ref().is_some_and(|(id, _)| flags(*id).1),
            Cancelled
        );
        Ok(())
    }

    pub(super) fn phase(&self, state: &AppState, phase: &str) -> Result<()> {
        self.check()?;
        if let Some((id, _)) = &self.active {
            state.db.with_conn(|db| {
                let rows = db.execute(
                    "UPDATE tasks SET output=output||?1 WHERE id=?2 AND status='running'",
                    params![format!("[extract {phase}]\n"), id],
                )?;
                ensure!(rows == 1, "extraction is no longer active");
                Ok(())
            })?;
        }
        Ok(())
    }

    // Once the first rename starts, complete publication or rollback.
    pub(super) fn commit(&mut self) -> Result<()> {
        if let Some((_, mut control)) = self.active.take() {
            ensure!(control.close().is_none(), Cancelled);
        }
        Ok(())
    }
}

fn failure(error: &anyhow::Error) -> String {
    let code = if error.is::<files::RevisionConflict>() {
        "changed"
    } else {
        match error
            .downcast_ref::<std::io::Error>()
            .map(std::io::Error::kind)
        {
            Some(ErrorKind::AlreadyExists) => "conflict",
            Some(ErrorKind::StorageFull) => "space",
            Some(ErrorKind::TimedOut) => "timeout",
            _ => "failed",
        }
    };
    // Preserve concrete diagnostics including any rollback paths. Encode them
    // as one string so member names can never inject task progress records.
    format!("[extract {code}] {}", serde_json::json!(error.to_string()))
}

impl Extraction {
    pub(crate) fn enqueue(self, state: AppState, actor: String, ip: String) -> Result<i64> {
        ensure!(
            !self.revision.is_empty() && !self.dir.trim().is_empty(),
            "review the archive and destination first"
        );
        let plan = Plan::prepare(&state, &self.path, &self.revision, &self.dir, self.folder)?;
        let target = plan.destination();
        let source = files::clean_path_str(&plan.source);
        let guard = plan.reserve()?;
        let (id, mut control) = state.db.with_conn(|db| {
            let tx = db.unchecked_transaction()?;
            let output = format!(
                "[extract source] {}\n[extract queued]\n",
                serde_json::json!(source)
            );
            tx.execute(
                "INSERT INTO tasks(action,target,status,output,created_at)
                      VALUES(?1,?2,'running',?3,unixepoch())",
                params![ACTION, target, output],
            )?;
            let id = tx.last_insert_rowid();
            let control = Control::register(id)?;
            tx.commit()?;
            Ok((id, control))
        })?;
        tokio::spawn(async move {
            let db = state.db.clone();
            let result = tokio::task::spawn_blocking(move || -> Result<_> {
                let _lock = guard;
                let mut monitor = Monitor {
                    active: Some((id, control)),
                };
                plan.run(&state, &mut monitor)
            })
            .await
            .map_err(anyhow::Error::from)
            .and_then(|result| result);
            let (status, message) = match result {
                Ok((count, bytes)) => (
                    "success",
                    format!("[extract saved] {count} {bytes}\n[progress] 100\n"),
                ),
                Err(err) if err.is::<Cancelled>() => {
                    ("cancelled", "[extract cancelled]\n".to_owned())
                }
                Err(err) => ("failed", failure(&err)),
            };
            if let Err(err) = tokio::task::spawn_blocking(move || {
                if let Err(err) = db.with_conn(|conn| {
                    conn.execute(
                        "UPDATE tasks SET status=?1,output=output||?2,finished_at=unixepoch()
                        WHERE id=?3 AND status='running'",
                        params![status, message, id],
                    )?;
                    Ok(())
                }) {
                    tracing::error!("finish archive extraction #{id}: {err}");
                }
                db.log_operation(
                    "files",
                    ACTION,
                    &format!("{source} → {target} / #{id}"),
                    &actor,
                    &ip,
                    status,
                );
            })
            .await
            {
                tracing::error!("archive completion worker #{id}: {err}");
            }
        });
        Ok(id)
    }
}
