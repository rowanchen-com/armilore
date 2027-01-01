//! Interrupted releases have no automatic replay. Reclaim the fetch worker and
//! hidden stage only. A published tree or unit may already be serving requests.
use super::sandbox;
use crate::{db::Database, files::Staging, state::AppState};
use anyhow::{Result, ensure};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    git_worker: String,
    stage: Option<(String, String)>,
}

pub(super) fn record(
    db: &Database,
    task: i64,
    git: &sandbox::Session,
    stage: Option<(&str, &str)>,
) -> Result<()> {
    let data = serde_json::to_string(&Checkpoint {
        git_worker: git.id().to_owned(),
        stage: stage.map(|(file, identity)| (file.to_owned(), identity.to_owned())),
    })?;
    db.with_conn(|c| {
        let changed = c.execute(
            "INSERT INTO task_checkpoints (task_id, payload_json, recoverable, updated_at)
             SELECT id, ?2, 0, unixepoch() FROM tasks
             WHERE id=?1 AND action='project.release' AND status='running'
             ON CONFLICT(task_id) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at",
            params![task, data],
        )?;
        ensure!(changed == 1, "release task unavailable");
        Ok(())
    })
}

async fn discard(state: &AppState, task: i64, raw: &str) -> Result<()> {
    let checkpoint: Checkpoint = serde_json::from_str(raw)?;
    sandbox::retire(&checkpoint.git_worker).await?;
    if let Some((name, identity)) = checkpoint.stage {
        let parent = state.layout.docker_dir.join("projects");
        tokio::task::spawn_blocking(move || {
            Staging::discard_interrupted(&parent, &name, &identity)
        })
        .await??;
    }
    state.db.with_conn(|c| {
        c.execute(
            "DELETE FROM task_checkpoints WHERE task_id=?1 AND payload_json=?2",
            params![task, raw],
        )?;
        Ok(())
    })
}

pub(crate) async fn resume_interrupted(state: &AppState) -> Result<()> {
    let pending = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT p.task_id, p.payload_json FROM task_checkpoints p JOIN tasks t ON t.id=p.task_id
             WHERE t.action='project.release' AND t.status='interrupted'
             AND CASE WHEN json_valid(p.payload_json)
                 THEN json_type(p.payload_json,'$.git_worker')='text' END",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for (task, payload) in pending {
        if let Err(error) = discard(state, task, &payload).await {
            tracing::warn!("cannot clean interrupted Git release #{task}: {error:#}");
        }
    }
    Ok(())
}
