//! Idempotent handoff from a private upload to a task. Store a scoped digest
//! in the same transaction as the job. This never authorizes automatic replay.
use crate::{auth::sha256_hex, db::Database};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::json;

#[derive(Clone)]
pub(crate) struct UploadReceipt {
    action: &'static str,
    payload: String,
}

pub(crate) struct Accepted {
    pub id: i64,
    pub status: String,
}

impl UploadReceipt {
    pub(crate) fn new(action: &'static str, binding: &str, id: &str) -> Result<Self> {
        ensure!(
            uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id),
            "invalid upload ID"
        );
        let key = sha256_hex(format!("{action}:{binding}:{id}"));
        Ok(Self {
            action,
            payload: serde_json::to_string(&json!({"upload":key}))?,
        })
    }

    pub(crate) fn save(&self, tx: &Transaction<'_>, task: i64) -> Result<()> {
        tx.execute(
            "INSERT INTO task_checkpoints(task_id,payload_json,recoverable,max_retries,updated_at)
             VALUES(?1,?2,0,0,unixepoch())",
            params![task, self.payload],
        )?;
        Ok(())
    }

    pub(crate) fn latest(&self, db: &Database) -> Result<Option<Accepted>> {
        db.with_conn(|conn| {
            Ok(conn
                .query_row(
                    "SELECT t.id,t.status FROM task_checkpoints p JOIN tasks t ON t.id=p.task_id
                 WHERE t.action=?1 AND p.payload_json=?2 AND p.recoverable=0
                 ORDER BY t.id DESC LIMIT 1",
                    params![self.action, self.payload],
                    |row| {
                        Ok(Accepted {
                            id: row.get(0)?,
                            status: row.get(1)?,
                        })
                    },
                )
                .optional()?)
        })
    }
}
