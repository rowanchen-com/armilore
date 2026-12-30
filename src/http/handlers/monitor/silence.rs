//! Pause one rule's outbound notifications without pausing evaluation.
use crate::{
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) fn active(c: &Connection, admin: bool) -> rusqlite::Result<BTreeMap<i64, Value>> {
    let mut stmt = c.prepare(
        "SELECT id,silence_until,silence_by,silence_note FROM alert_rules
         WHERE enabled=1 AND silence_until>unixepoch()",
    )?;
    let rows = stmt.query_map([], |r| {
        let mut entry = json!({"until":r.get::<_,i64>(1)?});
        if admin {
            entry["actor"] = json!(r.get::<_, String>(2)?);
            entry["note"] = json!(r.get::<_, String>(3)?);
        }
        Ok((r.get::<_, i64>(0)?, entry))
    })?;
    rows.collect()
}

#[derive(Deserialize)]
pub struct Change {
    revision: i64,
    silence_revision: i64,
    minutes: i64,
    #[serde(default)]
    note: String,
}

enum Outcome {
    Saved(i64),
    Sending,
    Changed,
}

pub async fn set(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<Change>,
) -> ApiResult {
    let note = req.note.trim();
    if !(0..=10080).contains(&req.minutes)
        || note.chars().count() > 160
        || note.chars().any(char::is_control)
        || req.minutes == 0 && !note.is_empty()
    {
        return Err(ApiError::bad_request("invalid silence duration or note"));
    }
    let resume = req.minutes == 0;
    let outcome=state.db.with_conn(|c|{
        let tx=c.unchecked_transaction()?;
        let now=tx.query_row("SELECT unixepoch()",[],|r|r.get::<_,i64>(0))?;
        let until=if resume {0}else{now+req.minutes*60};
        let actor=if resume {""}else{user.username.as_str()};
        if tx.execute(
            "UPDATE alert_rules SET silence_until=?1,silence_by=?2,silence_note=?3,
                 silence_revision=silence_revision+1
             WHERE id=?4 AND revision=?5 AND silence_revision=?6 AND enabled=1
               AND EXISTS(SELECT 1 FROM alert_subscriptions WHERE rule_id=?4) AND (?1>0 OR silence_until>?7)",
            params![until,actor,note,id,req.revision,req.silence_revision,now],
        )?!=1{return Ok(Outcome::Changed)}
        if !resume {
            // A claimed HTTP request cannot be recalled. Do not report a
            // successful pause while it may still leave the panel.
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM notification_deliveries d
                 JOIN alert_events a ON a.id=d.alert_id WHERE a.rule_id=?1 AND d.state='sending')",
                [id],|r|r.get::<_,bool>(0),
            )? {return Ok(Outcome::Sending)}
            tx.execute(
                "UPDATE alert_events SET silenced=1,resume_pending=(ack_at IS NULL)
                 WHERE rule_id=?1 AND resolved_at IS NULL",[id]
            )?;
            // Recheck open incidents at the next live reading after maintenance.
            // Finished incidents keep their original message order.
            tx.execute(
                "UPDATE notification_deliveries
                 SET state='retired',detail='muted',updated_at=?2,next_at=0
                 WHERE state IN ('queued','failed') AND event IN ('firing','reminder')
                   AND alert_id IN (SELECT id FROM alert_events WHERE rule_id=?1 AND resolved_at IS NULL)",
                params![id,now],
            )?;
        }
        tx.commit()?;
        Ok(Outcome::Saved(until))
    })?;
    let until = match outcome {
        Outcome::Saved(until) => until,
        Outcome::Changed => {
            return Err(ApiError {
                status: StatusCode::CONFLICT,
                message: "alert rule or silence changed".into(),
            });
        }
        Outcome::Sending => {
            return Err(ApiError {
                status: StatusCode::CONFLICT,
                message: "notification delivery in progress".into(),
            });
        }
    };
    state.db.log_operation(
        "monitor",
        if resume { "resume" } else { "silence" },
        &format!("alert #{id} · {} min", req.minutes),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"until":until}))
}
