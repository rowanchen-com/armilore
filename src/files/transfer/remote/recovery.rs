//! Opt-in restart recovery. Task history and the visible upload manifest never
//! contain the link, redirects or validators. Use the existing protected store
//! only for this small record, never for the downloaded file.
use super::super::{
    output::{Failure, Job, Source},
    resumable::OutputStage,
};
use crate::{auth::Principal, credentials::Store, files, http_client, state::AppState};
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use std::{
    fs::Metadata,
    sync::Arc,
    time::{Duration, Instant},
};
use url::Url;

const MAX_IDLE: i64 = 24 * 3600;

#[derive(Clone, Serialize, Deserialize)]
pub(super) enum Position {
    Start,
    Range {
        written: u64,
        total: Option<u64>,
        final_url: String,
        etag: String,
    },
    Complete {
        size: u64,
        revision: String,
    },
}

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    owner: i64,
    actor: String,
    session: String,
    file: String,
    url: String,
    expected: String,
    saved: i64,
    position: Position,
}

#[derive(Clone)]
pub(in crate::files::transfer) struct Journal {
    state: Arc<AppState>,
    task: i64,
    target: String,
    record: Record,
    last: Instant,
    pub(in crate::files::transfer) recovered: bool,
}

impl Journal {
    pub(in crate::files::transfer) fn new(
        state: &AppState,
        task: i64,
        stage: &OutputStage,
        url: &Url,
        expected: &str,
        user: &Principal,
    ) -> Result<Self> {
        ensure!(
            user.is_admin() && user.id > 0,
            "restart recovery requires an administrator account"
        );
        let file = stage.open()?.metadata()?;
        ensure!(file.len() == 0, "unexpected download contents");
        Ok(Self {
            state: Arc::new(state.clone()),
            task,
            target: stage.target(),
            last: Instant::now(),
            recovered: false,
            record: Record {
                owner: user.id,
                actor: user.username.clone(),
                session: stage.id()?.to_owned(),
                file: files::identity(&file),
                url: url.to_string(),
                expected: expected.to_owned(),
                saved: Timestamp::now().as_second(),
                position: Position::Start,
            },
        })
    }

    fn payload(&self) -> Result<String> {
        let sealed = Store::Download.seal(
            &self.state.layout,
            self.task,
            &self.target,
            &serde_json::to_string(&self.record)?,
        )?;
        Ok(serde_json::json!({"download":sealed}).to_string())
    }

    pub(in crate::files::transfer) fn insert(&self, tx: &Transaction<'_>) -> Result<()> {
        // Application replay must never consume this record.
        tx.execute(
            "INSERT INTO task_checkpoints(task_id,payload_json,recoverable,updated_at)
                    VALUES(?1,?2,0,unixepoch())",
            params![self.task, self.payload()?],
        )?;
        Ok(())
    }

    pub(super) fn position(&self, meta: &Metadata) -> Result<&Position, Failure> {
        if self.record.file != files::identity(meta) {
            return Err(Failure::Checkpoint);
        }
        Ok(&self.record.position)
    }

    pub(super) fn due(&self, written: u64) -> bool {
        let last = match &self.record.position {
            Position::Range { written, .. } => *written,
            _ => 0,
        };
        let delta = written.saturating_sub(last);
        let elapsed = self.last.elapsed();
        // Save an early prefix, then limit fsync and database activity on fast
        // links. Slow connections still make durable progress.
        delta > 0
            && ((last == 0 && delta >= 1024 * 1024)
                || (delta >= 32 * 1024 * 1024 && elapsed >= Duration::from_secs(3))
                || elapsed >= Duration::from_secs(if last == 0 { 5 } else { 20 }))
    }

    pub(super) async fn save(&mut self, position: Position) -> Result<(), Failure> {
        self.record.position = position;
        self.record.saved = Timestamp::now().as_second();
        let next = self.clone();
        let updated = tokio::task::spawn_blocking(move || next.persist())
            .await
            .map_err(|_| Failure::Checkpoint)?
            .map_err(|_| Failure::Checkpoint)?;
        if !updated {
            return Err(Failure::Cancelled);
        }
        self.last = Instant::now();
        Ok(())
    }

    fn persist(&self) -> Result<bool> {
        let payload = self.payload()?;
        self.state.db.with_conn(|db| {
            // A cancellation removes this row. Never resurrect it with an upsert.
            let count = db.execute(
                "UPDATE task_checkpoints SET payload_json=?1, updated_at=unixepoch()
                 WHERE task_id=?2 AND EXISTS(SELECT 1 FROM tasks WHERE id=?2 AND status='running')",
                params![payload, self.task],
            )?;
            Ok(count == 1)
        })
    }

    fn restore(state: &AppState, task: i64, target: String, sealed: &str) -> Result<()> {
        let text = Store::Download.open(&state.layout, task, &target, sealed)?;
        let record: Record = serde_json::from_str(&text)?;
        let age = Timestamp::now().as_second().saturating_sub(record.saved);
        ensure!((0..MAX_IDLE).contains(&age), "download checkpoint expired");
        let url = http_client::public_endpoint(&record.url)?;
        let stage = OutputStage::recover(state, &record.session, &target)?;
        let plan = Job::reserve(
            stage,
            Source::Download {
                url,
                persistent: true,
            },
            record.expected.clone(),
        )?;
        let actor = record.actor.clone();
        state.db.with_conn(|db| {
            let tx = db.unchecked_transaction()?;
            let authorized = tx.execute(
                "UPDATE tasks SET status='running', finished_at=NULL, output=?1
                 WHERE id=?2 AND status='interrupted' AND action='files.download' AND target=?3
                 AND EXISTS(SELECT 1 FROM users WHERE id=?4 AND username=?5
                            AND enabled=1 AND role='admin')",
                params!["[fetch recovering]\n", task, target, record.owner, actor],
            )?;
            ensure!(authorized == 1, "download no longer authorized");
            let claimed = tx.execute(
                "UPDATE task_checkpoints SET retry_count=retry_count+1
                 WHERE task_id=?1 AND retry_count<max_retries
                 AND json_extract(payload_json,'$.download')=?2",
                params![task, sealed],
            )?;
            ensure!(claimed == 1, "download restart limit reached");
            tx.commit()?;
            Ok(())
        })?;
        let journal = Self {
            state: Arc::new(state.clone()),
            task,
            target,
            record,
            last: Instant::now(),
            recovered: true,
        };
        plan.start(state.clone(), task, actor, "restart".into(), Some(journal))
    }
}

// Claim eligible staging directories before the first expiry sweep. Acquiring
// output slots happens asynchronously, so startup never waits on remote DNS.
pub(crate) async fn resume_interrupted(state: &AppState) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || resume_jobs(&state))
        .await
        .context("download recovery worker")?
}

fn resume_jobs(state: &AppState) -> Result<()> {
    let rows = state.db.with_conn(|db| {
        let mut stmt = db.prepare(
            "SELECT t.id,t.target,json_extract(p.payload_json,'$.download')
             FROM task_checkpoints p JOIN tasks t ON t.id=p.task_id
             WHERE t.action='files.download' AND t.status='interrupted'
             AND json_type(CASE WHEN json_valid(p.payload_json) THEN p.payload_json END,'$.download')='text'
             ORDER BY t.id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for (task, target, sealed) in rows {
        if Journal::restore(state, task, target, &sealed).is_ok() {
            continue;
        }
        tracing::warn!("could not recover download #{task}");
        state.db.with_conn(|db| {
            let tx = db.unchecked_transaction()?;
            let interrupted = tx.execute(
                "UPDATE tasks SET output=?1 WHERE id=?2 AND status='interrupted'",
                params!["[fetch restorefailed]\n", task],
            )?;
            if interrupted == 1 {
                tx.execute("DELETE FROM task_checkpoints WHERE task_id=?1", [task])?;
            }
            tx.commit()?;
            Ok(())
        })?;
    }
    Ok(())
}
