//! Background operations record only progress, never the command or credentials.
//! Mutually exclusive jobs reserve a target in a single SQLite statement.
use crate::db::Database;
use anyhow::{Result, ensure};
use rusqlite::params;

pub(crate) fn reserve(
    db: &Database,
    action: &str,
    target: &str,
    header: &str,
    busy: &str,
) -> Result<i64> {
    db.with_conn(|c| {
        let changed = c.execute(
            "INSERT INTO tasks(action,target,status,output,created_at)
             SELECT ?1,?2,'running',?3,unixepoch()
             WHERE NOT EXISTS (SELECT 1 FROM tasks
             WHERE action=?1 AND target=?2 AND status='running')",
            params![action, target, header],
        )?;
        ensure!(changed == 1, "{busy}");
        Ok(c.last_insert_rowid())
    })
}

pub(crate) fn append(db: &Database, id: i64, line: impl AsRef<str>) -> Result<()> {
    db.with_conn(|c| {
        let changed = c.execute(
            "UPDATE tasks SET output=output||?1 WHERE id=?2 AND status='running'",
            params![line.as_ref(), id],
        )?;
        ensure!(changed == 1, "task unavailable");
        Ok(())
    })
}

pub(crate) fn finish(db: &Database, id: i64, status: &str, output: &str) {
    if let Err(err) = db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let changed = tx.execute(
            "UPDATE tasks SET status=?2,output=output||?3,finished_at=unixepoch()
             WHERE id=?1 AND status='running'",
            params![id, status, output],
        )?;
        ensure!(changed == 1, "task unavailable");
        tx.execute(
            "DELETE FROM task_checkpoints WHERE task_id=?1 AND recoverable=0
             AND EXISTS (SELECT 1 FROM tasks WHERE id=?1 AND action='project.release')",
            [id],
        )?;
        tx.commit()?;
        Ok(())
    }) {
        tracing::error!("cannot finish task #{id}: {err}");
    }
}
