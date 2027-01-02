//! Library entries are snapshots. Editing one never changes a scheduled command.
use super::*;
use crate::{credentials::Store, http::extract::AdminSession, tasks::journal};
use anyhow::ensure;

pub(super) async fn list(State(state): State<AppState>, _: AdminSession) -> ApiResult {
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id,name,revision FROM schedule_library ORDER BY name")?;
        let rows = stmt.query_map([], |r| Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })?;
    private(json!(rows))
}

fn private(value: serde_json::Value) -> ApiResult {
    let mut response = ok_value(value)?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    action: String,
    id: Option<i64>,
    revision: Option<i64>,
    name: Option<String>,
    body: Option<String>,
    confirm: Option<String>,
}
pub(super) async fn change(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Request>,
) -> ApiResult {
    let action = match req.action.as_str() {
        "read" => "script.read",
        "save" => "script.save",
        "delete" => "script.delete",
        "run" => "script.run",
        _ => return Err(ApiError::bad_request("unknown script action")),
    };
    let _guard = crate::ops::lock_resource("schedule-library").await;
    let result = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let id = if let Some(id) = req.id {
            let valid: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM schedule_library WHERE id=?1 AND revision=?2)", params![id, req.revision], |r| r.get(0))?;
            ensure!(valid, "script changed, reload the library");
            id
        } else {
            ensure!(req.action == "save" && tx.query_row("SELECT count(*) FROM schedule_library", [], |r| r.get::<_, i64>(0))? < 256, "invalid script or library full");
            tx.execute("INSERT INTO schedule_library(name) VALUES('')", [])?;
            tx.last_insert_rowid()
        };
        let mut body = None;
        match req.action.as_str() {
            "save" => {
                let name = req.name.as_deref().unwrap_or("").trim();
                let source = req.body.as_deref().unwrap_or("");
                ensure!(!name.is_empty() && name.len() <= 128 && !name.chars().any(char::is_control) && !source.trim().is_empty() && !source.contains('\0') && source.len() <= 65536, "invalid script name or body");
                let sealed = Store::Schedule.seal(&state.layout, id, "library", &source.replace("\r\n", "\n"))?;
                tx.execute("UPDATE schedule_library SET name=?1,payload=?2,revision=revision+1 WHERE id=?3", params![name, sealed, id])?;
            }
            "delete" => {
                tx.execute("DELETE FROM schedule_library WHERE id=?1", [id])?;
            }
            _ => {
                let (name, sealed): (String, String) = tx.query_row("SELECT name,payload FROM schedule_library WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
                ensure!(req.action != "run" || req.confirm.as_deref() == Some(&name), "confirm the selected script");
                body = Some(Store::Schedule.open(&state.layout, id, "library", &sealed)?);
            }
        }
        tx.commit()?;
        Ok((id, body))
    });
    state.db.try_log_operation(
        "schedule",
        action,
        &req.id.unwrap_or_default().to_string(),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    )?;
    let (id, body) = result?;
    if let Some(script) = body {
        if req.action == "read" {
            return private(json!(script));
        }
        let task = journal::reserve(
            &state.db,
            "schedule.shell",
            &format!("library-{id}"),
            "",
            "script already running",
        )?;
        tokio::spawn(async move {
            let result = schedules::maintenance::execute(script, Some((&state.db, task))).await;
            match result {
                Ok(output) => journal::finish(&state.db, task, "success", &output),
                Err(error) => journal::finish(&state.db, task, "failed", &error.to_string()),
            }
        });
        return private(json!({"id":task}));
    }
    private(json!({"id":id}))
}
