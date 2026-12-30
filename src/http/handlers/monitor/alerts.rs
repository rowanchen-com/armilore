//! Read-only users can inspect measurements and incidents. Only administrators
//! manage destinations, acknowledge events or inspect notification payloads.
use crate::{
    http::{
        error::{ApiError, ApiResult, ok_json, ok_value},
        extract::{AdminUser, AuthUser, client_ip},
    },
    state::AppState,
    telemetry::alerts::rules::{self, Rule},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;

pub async fn targets(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let (apps, certificates, databases, deadlines, sites) = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT name FROM app_installs WHERE service_status<>'installed' ORDER BY name",
        )?;
        let apps = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let certs = crate::telemetry::alerts::health::certificates(c)?
            .into_iter()
            .filter(|(_, expiration)| *expiration > 0)
            .map(|(name, _)| name)
            .collect::<Vec<_>>();
        let sites = crate::telemetry::alerts::websites::inventory(c)?;
        let deadlines = sites
            .iter()
            .filter(|s| s.expires > 0)
            .map(|s| s.target.clone())
            .collect::<Vec<_>>();
        let active = sites
            .into_iter()
            .filter(|s| s.enabled)
            .map(|s| s.target)
            .collect::<Vec<_>>();
        Ok((
            apps,
            certs,
            crate::telemetry::alerts::databases::names(c)?,
            deadlines,
            active,
        ))
    })?;
    let projects = crate::host::daemons::inventory()
        .ok()
        .map(|units| units.into_keys().collect::<Vec<_>>());
    ok_value(
        json!({"website":sites,"website_expire":deadlines,"database":databases,"project":projects,"app":apps,"cert_expire":certificates,"container":state.telemetry.container_names()}),
    )
}

pub async fn thresholds(State(state): State<AppState>, AuthUser(user): AuthUser) -> ApiResult {
    let (mut items, mut windows) = state.db.with_conn(|c| {
        Ok((
            rules::list(c, false)?,
            super::silence::active(c, user.is_admin())?,
        ))
    })?;
    let mut data = Vec::with_capacity(items.len());
    for rule in &mut items {
        if !user.is_admin() {
            rule.channels.clear();
        }
        let mut row = json!(rule);
        if let Some(window) = windows.remove(&rule.id) {
            row["silence"] = window;
        }
        row["observations"] = json!(state.telemetry.alerts.observations(rule));
        data.push(row);
    }
    ok_json(data)
}

fn conflict() -> ApiError {
    ApiError {
        status: StatusCode::CONFLICT,
        message: "alert rule or channel changed".into(),
    }
}

fn stop(c: &Connection, id: i64, reason: &str) -> anyhow::Result<()> {
    anyhow::ensure!(!c.query_row(
        "SELECT EXISTS(SELECT 1 FROM notification_deliveries d JOIN alert_events a ON d.alert_id=a.id
           WHERE a.rule_id=?1 AND d.state='sending')",[id],|r|r.get::<_,bool>(0))?,
        "notification delivery in progress");
    c.execute(
        "UPDATE alert_events SET resume_pending=0,resolved_at=max(raised_at,unixepoch()),reason=?2
        WHERE rule_id=?1 AND resolved_at IS NULL",
        params![id, reason],
    )?;
    c.execute("UPDATE notification_deliveries SET state='retired',detail='replaced',updated_at=unixepoch()
        WHERE alert_id IN (SELECT id FROM alert_events WHERE rule_id=?1) AND state IN ('queued','failed')",[id])?;
    Ok(())
}

fn check_destinations(c: &Connection, state: &AppState, rule: &Rule) -> anyhow::Result<bool> {
    for channel in &rule.channels {
        let valid = if rule.enabled {
            crate::notifications::check_channel(c, &state.layout, channel.id, channel.revision)?
        } else {
            c.query_row(
                "SELECT EXISTS(SELECT 1 FROM notification_channels WHERE id=?1 AND revision=?2)",
                params![channel.id, channel.revision],
                |r| r.get(0),
            )?
        };
        if !valid {
            return Ok(false);
        }
    }
    Ok(true)
}

pub async fn create(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(mut rule): Json<Rule>,
) -> ApiResult {
    rule.channels.sort_unstable_by_key(|channel| channel.id);
    if !rule.valid() || rule.id != 0 {
        return Err(ApiError::bad_request("invalid alert rule"));
    }
    let id = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        if !check_destinations(&tx, &state, &rule)? {
            return Ok(None);
        }
        tx.execute("INSERT INTO alert_rules(name,metric,target,operator,threshold,enabled,hits,clear_hits,repeat_minutes,repeat_limit)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![rule.name,rule.metric,rule.target,rule.operator,rule.threshold,rule.enabled,
                rule.hits,rule.clear_hits,rule.repeat_minutes,rule.repeat_limit])?;
        let id = tx.last_insert_rowid();
        rule.subscribe(&tx,id)?;
        tx.commit()?;
        Ok(Some(id))
    })
    .map_err(|err|ApiError::bad_request(err.to_string()))?
    .ok_or_else(conflict)?;
    state.db.log_operation(
        "monitor",
        "create",
        &format!("alert #{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"id":id}))
}

#[derive(Deserialize)]
pub struct Edit {
    rules: Vec<Rule>,
}

pub async fn update(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(mut edit): Json<Edit>,
) -> ApiResult {
    for rule in &mut edit.rules {
        rule.channels.sort_unstable_by_key(|channel| channel.id);
    }
    if edit.rules.is_empty()
        || edit.rules.len() > 100
        || edit.rules.iter().enumerate().any(|(i, r)| {
            !r.valid() || r.id == 0 || edit.rules[..i].iter().any(|old| r.id == old.id)
        })
    {
        return Err(ApiError::bad_request("invalid alert rules"));
    }
    let saved = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let stored = rules::list(&tx, false)?;
        for rule in &edit.rules {
            let Some(old) = stored.iter().find(|r| r.id == rule.id && r.revision == rule.revision) else {
                return Ok(false);
            };
            if old.silence_revision!=rule.silence_revision {return Ok(false);}
            if old == rule { continue; }
            if !check_destinations(&tx, &state, rule)? {
                return Ok(false);
            }
            stop(&tx, rule.id, if rule.enabled { "changed" } else { "disabled" })?;
            if !rule.enabled || rule.channels.is_empty() {
                tx.execute("UPDATE alert_rules SET silence_until=0,silence_by='',silence_note='' WHERE id=?1",[rule.id])?;
            }
            let rows = tx.execute("UPDATE alert_rules SET name=?1,metric=?2,target=?3,operator=?4,threshold=?5,
               enabled=?6,hits=?7,clear_hits=?8,repeat_minutes=?9,repeat_limit=?10,revision=revision+1
               WHERE id=?11 AND revision=?12",
               params![rule.name,rule.metric,rule.target,rule.operator,rule.threshold,rule.enabled,
                   rule.hits,rule.clear_hits,rule.repeat_minutes,rule.repeat_limit,rule.id,rule.revision])?;
            if rows != 1 { return Ok(false); }
            rule.subscribe(&tx,rule.id)?;
        }
        tx.commit()?;
        Ok(true)
    }).map_err(|err|ApiError::bad_request(err.to_string()))?;
    if !saved {
        return Err(conflict());
    }
    let ids = edit
        .rules
        .iter()
        .map(|r| r.id.to_string())
        .collect::<Vec<_>>()
        .join(",");
    state.db.log_operation(
        "monitor",
        "thresholds",
        &format!("alert #{ids}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"saved":true}))
}

#[derive(Deserialize)]
pub struct Revision {
    revision: i64,
    #[serde(default)]
    silence_revision: i64,
}

pub async fn remove(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    Query(q): Query<Revision>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let removed = state
        .db
        .with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            stop(&tx, id, "deleted")?;
            if tx.execute(
                "DELETE FROM alert_rules WHERE id=?1 AND revision=?2 AND silence_revision=?3",
                params![id, q.revision, q.silence_revision],
            )? != 1
            {
                return Ok(false);
            }
            tx.commit()?;
            Ok(true)
        })
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    if !removed {
        return Err(conflict());
    }
    state.db.log_operation(
        "monitor",
        "delete",
        &format!("alert #{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"deleted":id}))
}

#[derive(Deserialize)]
pub struct AlertQuery {
    before: Option<i64>,
    active: Option<bool>,
    metric: Option<String>,
    limit: Option<i64>,
    acknowledged: Option<bool>,
    #[serde(default)]
    failed: bool,
    #[serde(default)]
    silenced: bool,
    #[serde(default)]
    q: String,
}

pub async fn events(
    State(state): State<AppState>,
    Query(q): Query<AlertQuery>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    if q.before.is_some_and(|n| n <= 0)
        || q.metric
            .as_deref()
            .is_some_and(|m| rules::unit(m).is_none())
        || q.q.chars().count() > 256
        || q.q.chars().any(char::is_control)
        || q.failed && !user.is_admin()
    {
        return Err(ApiError::bad_request("invalid alert filter"));
    }
    // Site targets start with their own #id. A bare #number always refers
    // to the event, so #1 cannot also match every site from #10 through #19.
    let term = q.q.trim();
    let event_id = term.strip_prefix('#').and_then(|id| id.parse::<i64>().ok());
    let events = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT a.id,a.name,a.metric,a.target,a.value,a.extreme,a.threshold,a.operator,
                a.rule_id,r.revision,a.raised_at,a.resolved_at,a.resolved_value,a.reason,a.ack_at,a.ack_by,a.silenced,a.resume_pending,
                (SELECT count(*) FROM notification_deliveries d WHERE d.alert_id=a.id) AS messages,
                (SELECT count(*) FROM notification_deliveries d WHERE d.alert_id=a.id AND d.state='failed') AS errors
             FROM alert_events a LEFT JOIN alert_rules r ON r.id=a.rule_id WHERE a.id<?1 AND (?2 IS NULL OR (a.resolved_at IS NULL)=?2)
                AND (?3 IS NULL OR a.metric=?3) AND (?4 IS NULL OR (a.ack_at IS NOT NULL)=?4)
                AND (?5=0 OR EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.alert_id=a.id AND d.state='failed'))
                AND (?7=0 OR a.silenced=1)
                AND (?9 IS NULL OR a.id=?9)
                AND (?9 IS NOT NULL OR ?8='' OR instr(lower(a.name),lower(?8))>0 OR instr(lower(a.target),lower(?8))>0)
             ORDER BY a.id DESC LIMIT ?6")?;
        let rows = stmt.query_map(params![
            q.before.unwrap_or(i64::MAX), q.active, q.metric, q.acknowledged, q.failed,
            q.limit.unwrap_or(50).clamp(1,100),q.silenced,term,event_id
        ], |r| {
            let mut item = json!({
                "id":r.get::<_,i64>("id")?,"name":r.get::<_,String>("name")?,
                "metric":r.get::<_,String>("metric")?,"target":r.get::<_,String>("target")?,
                "value":r.get::<_,f64>("value")?,"extreme":r.get::<_,f64>("extreme")?,
                "threshold":r.get::<_,f64>("threshold")?,"operator":r.get::<_,String>("operator")?,
                "raised_at":r.get::<_,i64>("raised_at")?,"resolved_at":r.get::<_,Option<i64>>("resolved_at")?,
                "resolved_value":r.get::<_,Option<f64>>("resolved_value")?,"reason":r.get::<_,String>("reason")?,
                "ack_at":r.get::<_,Option<i64>>("ack_at")?,
                "silenced":r.get::<_,bool>("silenced")?,
                "resume_pending":r.get::<_,bool>("resume_pending")?
            });
            if r.get::<_,Option<i64>>("resolved_at")?.is_none() {
                item["missing"]=json!(missing(&state,r)?);
            }
            if user.is_admin() {
                item["ack_by"] = json!(r.get::<_,Option<String>>("ack_by")?);
                item["messages"] = json!(r.get::<_,i64>("messages")?);
                item["errors"] = json!(r.get::<_,i64>("errors")?);
            }
            Ok(item)
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(events)
}

fn missing(state: &AppState, row: &rusqlite::Row<'_>) -> rusqlite::Result<bool> {
    let Some(revision) = row.get::<_, Option<i64>>("revision")? else {
        return Ok(false);
    };
    Ok(state.telemetry.alerts.unobserved(
        &row.get::<_, String>("metric")?,
        row.get("rule_id")?,
        revision,
        row.get("target")?,
        row.get("raised_at")?,
    ))
}

/// Decommission an unavailable target without disabling an all-target rule.
pub async fn close_missing(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let closed = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let missing_now = tx
            .query_row(
                "SELECT a.metric,a.target,a.raised_at,a.rule_id,r.revision
             FROM alert_events a JOIN alert_rules r ON r.id=a.rule_id
             WHERE a.id=?1 AND a.resolved_at IS NULL",
                [id],
                |row| missing(&state, row),
            )
            .optional()?
            .unwrap_or(false);
        if !missing_now || !crate::telemetry::alerts::close_absent(&tx, id, "manual")? {
            return Ok(false);
        }
        tx.commit()?;
        Ok(true)
    })?;
    if !closed {
        return Err(ApiError {
            status: StatusCode::CONFLICT,
            message: "event changed, target observed or delivery in progress".into(),
        });
    }
    state.db.log_operation(
        "monitor",
        "close",
        &format!("alert #{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"closed":id}))
}

pub async fn acknowledge(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    let changed = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        if tx.execute(
            "UPDATE alert_events SET ack_at=max(raised_at,unixepoch()),ack_by=?1,resume_pending=0
            WHERE id=?2 AND resolved_at IS NULL AND ack_at IS NULL",
            params![user.username, id],
        )? == 0
        {
            return Ok(false);
        }
        crate::telemetry::alerts::stop_reminders(&tx, id)?;
        tx.commit()?;
        Ok(true)
    })?;
    if !changed {
        return Err(ApiError {
            status: StatusCode::CONFLICT,
            message: "alert already closed or acknowledged".into(),
        });
    }
    state.db.log_operation(
        "monitor",
        "acknowledge",
        &format!("alert #{id}"),
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({"acknowledged":id}))
}

pub async fn deliveries(
    State(state): State<AppState>,
    Path((_, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT d.id AS delivery_id,d.channel_name,d.payload,d.state,d.attempts,
                    d.detail,d.next_at,d.updated_at,
                    d.state='failed' AND (d.superseded=1 OR EXISTS(SELECT 1 FROM notification_deliveries later
                      WHERE later.alert_key=d.alert_key AND later.channel_id=d.channel_id
                        AND later.id>d.id AND later.state<>'retired')) AS superseded,
                    CASE WHEN r.silence_until>unixepoch() THEN r.silence_until END AS held_until
             FROM notification_deliveries d JOIN alert_events e ON e.id=d.alert_id
             LEFT JOIN alert_rules r ON r.id=e.rule_id WHERE d.alert_id=?1 ORDER BY d.id DESC",
        )?;
        let rows = stmt.query_map([id], |r| {
            let mut receipt = crate::notifications::receipt(r)?;
            receipt["superseded"] = json!(r.get::<_, bool>("superseded")?);
            receipt["held_until"] = json!(r.get::<_, Option<i64>>("held_until")?);
            Ok(receipt)
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(rows)
}
