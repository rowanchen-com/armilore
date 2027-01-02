use super::*;
use crate::{
    credentials::Store,
    http::{
        error::{ApiResult, ok_json},
        extract::client_ip,
    },
    pty::ssh::{Client, Profile},
};
use anyhow::{Result, ensure};
use axum::{Json, http::HeaderValue};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

fn open(state: &AppState, owner: i64, id: i64, payload: &str) -> Result<Profile> {
    let s = Store::Terminal.open(&state.layout, owner, &format!("host:{id}"), payload)?;
    Ok(serde_json::from_str(&s)?)
}

pub(super) fn resolve(
    state: &AppState,
    owner: i64,
    id: i64,
    revision: i64,
) -> Result<Client, ApiError> {
    let payload: String = state
        .db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT payload FROM terminal_hosts WHERE user_id=?1 AND id=?2 AND revision=?3",
                params![owner, id, revision],
                |r| r.get(0),
            )?)
        })
        .map_err(|_| ApiError::conflict("SSH profile changed or missing"))?;
    Ok(Client::prepare(
        state.layout.tmp_dir(),
        open(state, owner, id, &payload)?,
    )?)
}

pub(super) async fn list(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
) -> ApiResult {
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id, revision, payload FROM terminal_hosts WHERE user_id=?1 ORDER BY id")?;
        let mut rows = stmt.query([user.id])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            let id = row.get::<_, i64>(0)?;
            let p = open(&state, user.id, id, &row.get::<_, String>(2)?)?;
            items.push(json!({"id":id,"revision":row.get::<_,i64>(1)?,"host":p.host,"group":p.group,"name":p.name,"method":p.method,"port":p.port,"user":p.user,"host_key":p.host_key}));
        }
        Ok(items)
    })?;
    let mut res = ok_json(rows)?;
    res.headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(res)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    action: String,
    id: i64,
    revision: i64,
    profile: Option<Profile>,
}
pub(super) async fn change(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(req): Json<Change>,
) -> ApiResult {
    let owner = user.id;
    let Change {
        action,
        id,
        revision,
        profile,
    } = req;
    let op = match action.as_str() {
        "delete" => "ssh.delete",
        "save" => "ssh.save",
        "test" => "ssh.test",
        _ => return Err(ApiError::bad_request("invalid SSH action")),
    };
    let result: Result<i64> = async {
        if action == "test" {
            let client = resolve(&state, owner, id, revision).map_err(|_| anyhow::anyhow!("SSH host unavailable"))?;
            client.check().await?;
            return Ok(id);
        }
        state.db.with_conn(|c| {
            if action == "delete" {
                ensure!(c.execute("DELETE FROM terminal_hosts WHERE user_id=?1 AND id=?2 AND revision=?3", params![owner, id, revision])? == 1, "SSH host changed");
                return Ok(id);
            }
            let p = profile.ok_or_else(|| anyhow::anyhow!("missing SSH host"))?;
            p.validate()?;
            let tx = c.unchecked_transaction()?;
            let id = if id == 0 {
                ensure!(revision == 0 && tx.query_row("SELECT count(*) FROM terminal_hosts WHERE user_id=?1", [owner], |r| r.get::<_, i64>(0))? < 128, "invalid revision or too many hosts");
                tx.execute("INSERT INTO terminal_hosts(user_id,payload,revision) VALUES(?1,'',0)", [owner])?;
                tx.last_insert_rowid()
            } else {
                id
            };
            let payload = Store::Terminal.seal(&state.layout, owner, &format!("host:{id}"), &serde_json::to_string(&p)?)?;
            ensure!(tx.execute("UPDATE terminal_hosts SET payload=?1,revision=revision+1 WHERE id=?2 AND user_id=?3 AND revision=?4", params![payload, id, owner, revision])? == 1, "SSH host changed");
            tx.commit()?;
            Ok(id)
        })
    }
    .await;
    state.db.log_operation(
        "terminal",
        op,
        &result.as_ref().unwrap_or(&id).to_string(),
        &user.username,
        &client_ip(&headers),
        if result.is_ok() { "success" } else { "failed" },
    );
    ok_json(result.map_err(|e| ApiError::bad_request(e.to_string()))?)
}
