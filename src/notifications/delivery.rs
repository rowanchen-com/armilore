//! Durable webhook delivery. Reserve under the database lock, release it before
//! any network I/O and reuse the event ID for every attempt, including redrives.
use super::Destination;
use crate::{
    config::Layout,
    db::Database,
    http_client::{self, Failure},
    state::AppState,
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;
use std::time::Duration;
use tokio::{
    task::JoinSet,
    time::{sleep, timeout},
};

/// One allowlist for both the wire payload and the administrator's history preview.
/// Use the original task values, even when the schedule has since been renamed.
fn payload(row: &rusqlite::Row<'_>) -> rusqlite::Result<serde_json::Value> {
    let column = row.as_ref().column_index("payload")?;
    if let Some(raw) = row.get::<_, Option<String>>(column)? {
        return serde_json::from_str(&raw).map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(
                column,
                rusqlite::types::Type::Text,
                Box::new(err),
            )
        });
    }
    let status: String = row.get("status")?;
    let event: String = row.get("event")?;
    let failures: i64 = row.get("failures")?;
    let mut message = json!({
        "source": "armilore",
        "event_id": row.get::<_,String>("event_id")?,
        "event": event,
        "consecutive_failures": if status=="success" {0} else {failures},
        "schedule_id": row.get::<_,i64>("schedule_id")?,
        "name": row.get::<_,String>("target")?,
        "task_id": row.get::<_,i64>("task_id")?,
        "action": row.get::<_,String>("action")?,
        "status": status,
        "started_at": row.get::<_,i64>("created_at")?,
        "finished_at": row.get::<_,Option<i64>>("finished_at")?,
        "trigger": if row.get::<_,bool>("manual")? {"manual"} else {"timer"}
    });
    if event == "recovered" {
        message["recovered_after"] = failures.into();
    }
    Ok(message)
}

pub(crate) fn receipt(row: &rusqlite::Row<'_>) -> rusqlite::Result<serde_json::Value> {
    Ok(json!({
        "id":row.get::<_,i64>("delivery_id")?,
        "channel":row.get::<_,String>("channel_name")?,
        "payload":payload(row)?,
        "state":row.get::<_,String>("state")?, "attempts":row.get::<_,i64>("attempts")?,
        "detail":row.get::<_,String>("detail")?, "next_at":row.get::<_,i64>("next_at")?,
        "updated_at":row.get::<_,i64>("updated_at")?
    }))
}

struct Event {
    id: i64,
    channel: i64,
    sealed: String,
    event_id: String,
    attempt: i64,
    body: Vec<u8>,
}

impl Event {
    fn reserve(c: &Connection) -> Result<Option<Self>> {
        let tx = c.unchecked_transaction()?;
        // Keep per-channel ordering without blocking other subscribers during backoff.
        let event = tx.query_row(
            "SELECT d.id,c.id,c.secret,d.event_id,d.attempts+1,d.event,d.failures,d.task_id,d.payload,
                    d.schedule_id,t.target,t.action,t.status,t.created_at,t.finished_at,r.minute<0 AS manual
             FROM notification_deliveries d LEFT JOIN tasks t ON t.id=d.task_id
             JOIN notification_channels c ON c.id=d.channel_id
             LEFT JOIN schedule_runs r ON r.task_id=d.task_id AND r.schedule_id=d.schedule_id
             WHERE d.state='queued' AND d.next_at<=unixepoch()
             AND (d.alert_id IS NULL OR NOT EXISTS(
               SELECT 1 FROM alert_events a JOIN alert_rules rule ON rule.id=a.rule_id
               WHERE a.id=d.alert_id AND rule.silence_until>unixepoch()))
             AND (d.schedule_id IS NULL OR NOT EXISTS(
               SELECT 1 FROM notification_deliveries earlier WHERE earlier.schedule_id=d.schedule_id
               AND earlier.id<d.id AND earlier.state IN ('queued','sending')))
             AND (d.alert_key IS NULL OR NOT EXISTS(
               SELECT 1 FROM notification_deliveries earlier WHERE earlier.alert_key=d.alert_key AND earlier.channel_id=d.channel_id
               AND earlier.id<d.id AND earlier.state IN ('queued','sending')))
             ORDER BY d.next_at,d.id LIMIT 1",[],|row|{
                let id = row.get::<_,i64>(0)?;
                let event_id = row.get::<_,String>(3)?;
                let body = payload(row)?.to_string().into_bytes();
                Ok(Self {id,channel:row.get(1)?,sealed:row.get(2)?,event_id,attempt:row.get(4)?,body})
            }).optional()?;
        if let Some(ref event) = event {
            ensure!(tx.execute("UPDATE notification_deliveries SET state='sending',
                attempts=attempts+1,updated_at=unixepoch(),next_at=0 WHERE id=?1 AND state='queued'",
                [event.id])?==1,"notification was already claimed");
        }
        tx.commit()?;
        Ok(event)
    }

    async fn send(&self, layout: &Layout) -> (&'static str, String) {
        let Ok(dest) = Destination::unlock(layout, self.channel, &self.sealed) else {
            return ("failed", "credentials".into());
        };
        if dest.kind == super::providers::Kind::Smtp {
            return match timeout(
                Duration::from_secs(20),
                super::smtp::send(&dest, &self.body, &self.event_id),
            )
            .await
            {
                Ok(Ok(())) => ("delivered", "smtp".into()),
                failed => (
                    if self.attempt < 3 { "queued" } else { "failed" },
                    if failed.is_err() { "timeout" } else { "SMTP" }.into(),
                ),
            };
        }
        let Ok(req) = dest.request(&self.event_id, &self.body) else {
            return ("failed", "credentials".into());
        };
        let (retry, reason) = match timeout(Duration::from_secs(10), http_client::send(&req)).await
        {
            Ok(Ok(result)) => {
                let code = result.status;
                if (200..300).contains(&code) {
                    if !dest.accepted(&result) {
                        return ("failed", "rejected".into());
                    }
                    return ("delivered", code.to_string());
                }
                (
                    matches!(code, 408 | 429 | 500 | 502 | 503 | 504),
                    code.to_string(),
                )
            }
            Err(_) => (true, "timeout".into()),
            Ok(Err(err)) => match err.downcast_ref::<Failure>() {
                Some(Failure::Blocked(_)) => (false, "blocked".into()),
                Some(Failure::Tls(_)) => (false, "tls".into()),
                Some(Failure::TooLarge(_)) => (false, "large".into()),
                Some(Failure::Lookup(_)) => (true, "dns".into()),
                None if err.is::<tokio::time::error::Elapsed>() => (true, "timeout".into()),
                None => (true, "network".into()),
            },
        };
        (
            if retry && self.attempt < 3 {
                "queued"
            } else {
                "failed"
            },
            reason,
        )
    }

    async fn deliver(&self, state: &AppState) -> Result<()> {
        let (status, detail) = self.send(&state.layout).await;
        let delay = if self.attempt == 1 { 30 } else { 120 };
        state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            ensure!(
                tx.execute(
                    "UPDATE notification_deliveries SET state=?1,detail=?2,updated_at=unixepoch(),
                next_at=CASE WHEN ?1='queued' THEN unixepoch()+?3 ELSE 0 END
                WHERE id=?4 AND event_id=?5 AND attempts=?6 AND state='sending'",
                    params![status, detail, delay, self.id, self.event_id, self.attempt]
                )? == 1,
                "notification was withdrawn"
            );
            // The operator may have acknowledged this incident, or it may have
            // recovered, while the request was in flight. Do not retry stale reminders.
            if status != "delivered" {
                tx.execute(
                    "UPDATE notification_deliveries SET state='retired',detail='ended',next_at=0
                   WHERE id=?1 AND event='reminder' AND alert_id IN
                      (SELECT id FROM alert_events WHERE id=notification_deliveries.alert_id
                         AND (ack_at IS NOT NULL OR resolved_at IS NOT NULL))",
                    [self.id],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
    }
}

pub(crate) async fn test(state: &AppState, id: i64, revision: i64) -> Result<String> {
    let sealed = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT secret FROM notification_channels WHERE id=?1 AND revision=?2",
            params![id, revision],
            |r| r.get::<_, String>(0),
        )?)
    })?;
    let event_id = uuid::Uuid::new_v4().simple().to_string();
    let body = serde_json::to_vec(
        &json!({"event":"test","name":"Armilore","event_id":event_id,"source":"armilore","status":"test"}),
    )?;
    let (status, receipt) = Event {
        id: 0,
        channel: id,
        sealed,
        event_id,
        attempt: 3,
        body,
    }
    .send(&state.layout)
    .await;
    ensure!(status == "delivered", "delivery failed ({receipt})");
    Ok(receipt)
}

pub(crate) fn redrive(db: &Database, delivery: i64, id: &str, attempts: i64) -> Result<()> {
    db.with_conn(|c| {
        ensure!(
            c.execute(
                "UPDATE notification_deliveries SET state='queued',next_at=unixepoch(),detail='',
           updated_at=unixepoch() WHERE id=?1 AND event_id=?2 AND attempts=?3
           AND state='failed' AND superseded=0 AND (EXISTS(
             SELECT 1 FROM schedule_notices n WHERE n.schedule_id=notification_deliveries.schedule_id
             AND n.channel_id=notification_deliveries.channel_id)
             OR EXISTS(SELECT 1 FROM alert_events a JOIN alert_rules r ON r.id=a.rule_id
                 JOIN alert_subscriptions s ON s.rule_id=r.id
                 WHERE a.id=notification_deliveries.alert_id AND r.enabled=1 AND r.silence_until<=unixepoch() AND s.channel_id=notification_deliveries.channel_id
                  AND NOT EXISTS(SELECT 1 FROM notification_deliveries later
                    WHERE later.alert_key=notification_deliveries.alert_key
                      AND later.channel_id=notification_deliveries.channel_id
                      AND later.id>notification_deliveries.id AND later.state<>'retired')
                  AND (notification_deliveries.event<>'reminder' OR (a.ack_at IS NULL AND a.resolved_at IS NULL))))",
                params![delivery, id, attempts]
            )? == 1,
            "delivery changed or cannot be retried"
        );
        Ok(())
    })
}

// Only run at startup or after all live workers have drained. An unfinished
// POST may already have reached its destination. Keep it for manual redrive.
fn recover(db: &Database) -> Result<()> {
    db.with_conn(|c| {
        c.execute("UPDATE notification_deliveries SET state='retired',detail='ended',updated_at=unixepoch()
           WHERE event='reminder' AND state='sending' AND EXISTS(
               SELECT 1 FROM alert_events a WHERE a.id=notification_deliveries.alert_id
               AND (a.ack_at IS NOT NULL OR a.resolved_at IS NOT NULL))",[])?;
        c.execute(
            "UPDATE notification_deliveries SET state='failed',detail='restart',
             updated_at=unixepoch() WHERE state='sending'",
            [],
        )?;
        Ok(())
    })
}

pub(crate) fn start(state: AppState) -> Result<()> {
    recover(&state.db)?;
    tokio::spawn(async move {
        let mut workers = JoinSet::new();
        let mut interrupted = false;
        loop {
            if interrupted && workers.is_empty() {
                if let Err(err) = recover(&state.db) {
                    tracing::error!("recover notifications: {err}");
                    sleep(Duration::from_secs(3)).await;
                    continue;
                }
                interrupted = false;
            }
            while !interrupted && workers.len() < 4 {
                match state.db.with_conn(Event::reserve) {
                    Ok(Some(event)) => {
                        let state = state.clone();
                        workers.spawn(async move { event.deliver(&state).await });
                    }
                    Ok(None) => break,
                    Err(err) => {
                        tracing::error!("claim notification: {err}");
                        break;
                    }
                }
            }
            tokio::select! {
                Some(result) = workers.join_next(), if !workers.is_empty() => {
                    if let Err(err) = result.map_err(anyhow::Error::from).and_then(|r| r) {
                        tracing::error!("notification worker stopped: {err}");
                        interrupted = true;
                    }
                }
                _ = sleep(Duration::from_secs(3)) => {}
            }
        }
    });
    Ok(())
}
