//! Background website batches. A checkpoint records exactly the row about to run.
//! After a restart, a row with unknown outcome must be reviewed, never replayed.
mod import;
mod plan;

use crate::{
    db::Database,
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    sites::apply,
    state::AppState,
    tasks::{self, Control},
};
use anyhow::{Result, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
pub(crate) use import::review;
pub use plan::Request;
use plan::{Plan, Row, Stage};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::json;

struct Record {
    status: String,
    plan: Plan,
    recoverable: bool,
}

impl Record {
    fn retryable(&self) -> bool {
        self.recoverable
            && matches!(self.status.as_str(), "failed" | "interrupted" | "cancelled")
            && self.plan.rows.iter().any(|row| {
                row.retried_by.is_none() && matches!(row.stage, Stage::Pending | Stage::Failed)
            })
    }
}

fn read(c: &Connection, id: i64) -> Result<Record> {
    let (status, raw, recoverable): (String, String, bool) = c.query_row(
        "SELECT t.status,p.payload_json,p.recoverable FROM tasks t
         JOIN task_checkpoints p ON p.task_id=t.id
         WHERE t.id=?1 AND t.action='website.batch'",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(Record {
        status,
        plan: serde_json::from_str(&raw)?,
        recoverable,
    })
}

pub async fn report(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let record = state
        .db
        .with_conn(|c| read(c, id))
        .map_err(|_| ApiError::not_found("website batch not found"))?;
    let (cancellable, cancelling) = tasks::flags(id);
    let plan = &record.plan;
    let rows: Vec<_> = plan.rows.iter().map(Row::view).collect();
    ok_value(json!({
        "id":id, "status":record.status, "operation":plan.operation,
        "rows":rows,
        "retryable":record.retryable(),
        "cancellable":cancellable,"cancelling":cancelling,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Retry {
    stage: Stage,
    count: usize,
    confirm: Option<String>,
}

pub async fn retry(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<Retry>,
) -> ApiResult {
    let (task, plan) = state
        .db
        .with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let parent = read(&tx, id)?;
            ensure!(parent.retryable(), "batch cannot be retried");
            ensure!(
                matches!(request.stage, Stage::Failed | Stage::Pending),
                "choose failed or pending websites"
            );
            let mut original = parent.plan;
            let mut selected = Vec::new();
            for row in &original.rows {
                if row.stage == request.stage && row.retried_by.is_none() {
                    let mut item = row.clone();
                    item.stage = Stage::Pending;
                    item.error.clear();
                    selected.push(item);
                }
            }
            ensure!(
                !selected.is_empty() && selected.len() == request.count,
                "selection already retried or changed"
            );
            let plan = Plan {
                operation: original.operation.clone(),
                rows: selected,
            };
            plan.confirm(request.confirm.as_deref())?;
            let task = insert(&tx, &plan)?;
            for row in &mut original.rows {
                if row.stage == request.stage && row.retried_by.is_none() {
                    row.retried_by = Some(task);
                }
            }
            save_plan(&tx, id, &original)?;
            tx.commit()?;
            Ok((task, plan))
        })
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    launch(state, task, plan, user.username, client_ip(&headers))
}

fn insert(c: &Connection, plan: &Plan) -> Result<i64> {
    let first = &plan.rows[0].domain;
    let count = plan.rows.len();
    let title = format!("{} · {first} ({count})", plan.operation.label());
    let changed = c.execute(
        "INSERT INTO tasks(action,target,status,output,created_at)
         SELECT 'website.batch',?1,'running','[progress] 0'||char(10),unixepoch()
         WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE action='website.batch' AND status='running')",
        [title],
    )?;
    ensure!(changed == 1, "another website batch is running");
    let id = c.last_insert_rowid();
    c.execute(
        "INSERT INTO task_checkpoints(task_id,payload_json,recoverable,updated_at)
        VALUES(?1,?2,1,unixepoch())",
        params![id, serde_json::to_string(plan)?],
    )?;
    Ok(id)
}

pub async fn start(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> ApiResult {
    let plan = request
        .plan(&state)
        .await
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    let id = state
        .db
        .with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let id = insert(&tx, &plan)?;
            tx.commit()?;
            Ok(id)
        })
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    launch(state, id, plan, user.username, client_ip(&headers))
}

fn launch(state: AppState, id: i64, mut plan: Plan, actor: String, ip: String) -> ApiResult {
    let control = Control::register(id).map_err(|e| {
        finish(&state.db, id, "failed", &format!("{e}\n"));
        ApiError::internal(e.to_string())
    })?;
    tokio::spawn(async move {
        let result = run(&state, id, &mut plan, control, &actor, &ip).await;
        match result {
            Ok(status) => finish(&state.db, id, status, ""),
            Err(e) => finish(&state.db, id, "failed", &format!("[checkpoint] {e:#}\n")),
        }
    });
    ok_value(json!({"task_id":id}))
}

fn save_plan(c: &Connection, id: i64, plan: &Plan) -> Result<()> {
    let changed = c.execute(
        "UPDATE task_checkpoints SET payload_json=?2,updated_at=unixepoch()
        WHERE task_id=?1 AND EXISTS(SELECT 1 FROM tasks WHERE id=?1 AND action='website.batch')",
        params![id, serde_json::to_string(plan)?],
    )?;
    ensure!(changed == 1, "website batch disappeared");
    Ok(())
}

async fn run(
    state: &AppState,
    id: i64,
    plan: &mut Plan,
    mut control: Control,
    actor: &str,
    ip: &str,
) -> Result<&'static str> {
    // Recheck even on retry. A change after the review must not leave a
    // partially migrated set of websites.
    let checked = tokio::select! {
        biased;
        _ = control.requested() => return Ok("cancelled"),
        result = plan.operation.guard_runtime(state, &plan.rows) => result,
    };
    let _runtime = match checked {
        Ok(guard) => guard,
        Err(err) => {
            let message: String = format!("{err:#}").chars().take(2000).collect();
            for row in &mut plan.rows {
                row.stage = Stage::Failed;
                row.error = message.clone();
            }
            state.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                save_plan(&tx, id, plan)?;
                tx.execute(
                    "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                    params![id, format!("[preflight] {message}\n")],
                )?;
                tx.commit()?;
                Ok(())
            })?;
            return Ok("failed");
        }
    };
    let total = plan.rows.len();
    let mut failed = false;
    for index in 0..total {
        // Stop between sites only. Never cancel a publication mid-reload.
        let guard = tokio::select! {
            biased;
            _ = control.requested() => return Ok("cancelled"),
            lock = apply::lock() => lock,
        };
        plan.rows[index].stage = Stage::Running;
        state.db.with_conn(|c| save_plan(c, id, plan))?;
        let row = &mut plan.rows[index];
        let result = plan.operation.execute(state, row).await;
        drop(guard);
        let status = match result {
            Ok(()) => {
                row.stage = Stage::Success;
                "success"
            }
            Err(e) => {
                failed = true;
                row.stage = Stage::Failed;
                row.error = format!("{e:#}").chars().take(2000).collect();
                "failed"
            }
        };
        state.db.log_operation(
            "website",
            &format!("website.batch.{}", plan.operation.label()),
            &row.domain,
            actor,
            ip,
            status,
        );
        let reason = row.error.replace(['\r', '\n'], " ");
        let message = format!(
            "[{status}] {} {reason}\n[progress] {}\n",
            row.domain,
            (index + 1) * 100 / total
        );
        state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            save_plan(&tx, id, plan)?;
            ensure!(
                tx.execute(
                    "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                    params![id, message]
                )? == 1,
                "website batch was interrupted"
            );
            tx.commit()?;
            Ok(())
        })?;
    }
    Ok(if failed { "failed" } else { "success" })
}

fn finish(db: &Database, id: i64, status: &str, detail: &str) {
    if let Err(e) = db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status=?2,output=output||?3,finished_at=unixepoch()
            WHERE id=?1 AND status='running'",
            params![id, status, detail],
        )?;
        Ok(())
    }) {
        tracing::error!("website batch #{id} completion failed: {e}");
    }
}
