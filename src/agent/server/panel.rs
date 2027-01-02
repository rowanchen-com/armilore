//! Read the panel database without starting the panel or modifying its state.
use crate::{config::Layout, telemetry::HistoryQuery};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};

pub(super) fn read(
    layout: &Layout,
    method: &str,
    params: Value,
    allow_terminal: bool,
) -> Result<Value> {
    let path = layout.db_path();
    if !path.try_exists()? {
        return Ok(json!({"available":false}));
    }
    let mut conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .context("open panel database")?;
    let tx = conn.transaction()?;
    crate::db::require_panel_database(&tx)?;
    let mut report = match method {
        "inventory.list" => {
            let mut page = super::inventory::list(&tx, params)?;
            page["logs"] = allow_terminal.into();
            page
        }
        "telemetry.history" => {
            let query: HistoryQuery = serde_json::from_value(params)?;
            query.window()?.archive(&tx)?
        }
        "tasks.log" => {
            // Task output may include arbitrary command output. Only agents that opted
            // in to shell access may expose it. The list never includes output.
            ensure!(allow_terminal, "task output requires terminal access");
            let request: LogRequest = serde_json::from_value(params)?;
            request.read(&tx)?
        }
        _ => bail!("unsupported panel query"),
    };
    tx.commit()?;
    report["available"] = true.into();
    Ok(report)
}

#[derive(serde::Deserialize)]
struct LogRequest {
    id: i64,
    before: Option<i64>,
}

impl LogRequest {
    fn read(self, conn: &Connection) -> Result<Value> {
        ensure!(
            self.id > 0 && self.before.is_none_or(|end| end > 0),
            "invalid task cursor"
        );
        // Use SQLite character offsets, not byte offsets that could split a UTF-8 sequence.
        let row = conn
            .query_row(
                "WITH log AS (
                SELECT status,output,
                       min(length(output),coalesce(?2,length(output))) AS stop
                FROM tasks WHERE id=?1
             )
             SELECT status,max(0,stop-32768),
                    substr(output,max(0,stop-32768)+1,min(stop,32768))
             FROM log",
                params![self.id, self.before],
                |r| {
                    Ok(json!({
                        "status":r.get::<_,String>(0)?,
                        "before":r.get::<_,i64>(1)?,
                        "output":r.get::<_,String>(2)?,
                    }))
                },
            )
            .context("read remote task log")?;
        Ok(row)
    }
}
