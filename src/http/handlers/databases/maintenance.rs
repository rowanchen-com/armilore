//! A maintenance job lives independently of its HTTP connection. Never
//! replay it automatically: earlier tables may already have been rewritten.
use crate::{
    databases::{
        diagnostics::maintenance::{Plan, interrupted},
        target::{Pinned, Target},
    },
    db::Database,
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
    tasks,
};
use anyhow::{Result, ensure};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    target: Target,
    plan: Plan,
}

struct Job {
    label: String,
    target: Pinned,
    plan: Plan,
}
impl Request {
    async fn prepare(self, state: &AppState) -> Result<Job> {
        let target = self.target.pin(state).await?;
        self.plan.validate(&target.source)?;
        let label = format!("{} / {}", target.name, self.plan.database);
        Ok(Job {
            label,
            target,
            plan: self.plan,
        })
    }
}
pub async fn submit(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Request>,
) -> ApiResult {
    let job = req
        .prepare(&state)
        .await
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let action = job.plan.operation.action();
    let task = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks(action,target,status,output,created_at)
                  VALUES(?1,?2,'running',?3,unixepoch())",
            params![
                action,
                job.label,
                tasks::maintenance::start(
                    &job.label,
                    job.plan.tables.iter().map(|table| table.label())
                )
            ],
        )?;
        Ok(c.last_insert_rowid())
    })?;
    let ip = client_ip(&headers);
    tokio::spawn(async move {
        let db = &state.db;
        let (status, last) = match job.run(db, task).await {
            Ok(()) => ("success", "[maintenance done]\n".to_owned()),
            Err(e) if e.is::<tasks::Cancelled>() => {
                ("cancelled", "[maintenance cancelled]\n".to_owned())
            }
            Err(e) => ("failed", format!("[maintenance failed] {e}\n")),
        };
        tasks::journal::finish(db, task, status, &last);
        db.log_operation(
            "database",
            action,
            &format!("{} / #{task}", job.label),
            &user.username,
            &ip,
            status,
        );
    });
    ok_value(json!({"task_id":task}))
}

impl Job {
    async fn run(&self, db: &Database, id: i64) -> Result<()> {
        let count = self.plan.tables.len();
        let mut failed = 0;
        // Never kill an in-progress rebuild or repair. Cancellation takes
        // effect before the next table, and disappears on the final one.
        let mut control = tasks::Control::register(id)?;
        for (index, table) in self.plan.tables.iter().enumerate() {
            let last = index + 1 == count;
            if (last && control.close().is_some()) || (!last && tasks::flags(id).1) {
                return Err(tasks::Cancelled.into());
            }
            let label = table.label();
            tasks::journal::append(
                db,
                id,
                format!("[maintenance running] {}/{} · {label}\n", index + 1, count),
            )?;
            let message = match self.plan.execute(&self.target.source, table).await {
                Ok(Some(rows)) => format!("[maintenance rows] {label} · {rows}"),
                Ok(None) => format!("[maintenance ok] {label}"),
                Err(e) if interrupted(&e) => {
                    tasks::journal::append(
                        db,
                        id,
                        format!("[maintenance unknown] {label} · {e}\n[maintenance halted]\n"),
                    )?;
                    anyhow::bail!("{}/{}", failed + 1, index + 1);
                }
                Err(e) => {
                    failed += 1;
                    format!("[maintenance error] {label} · {e}")
                }
            };
            tasks::journal::append(
                db,
                id,
                format!("{message}\n[progress] {}\n", (index + 1) * 100 / count),
            )?;
        }
        ensure!(failed == 0, "{failed}/{count}");
        Ok(())
    }
}
