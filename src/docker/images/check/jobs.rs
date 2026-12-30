//! A full inventory check belongs to the host. Browsers can disconnect without
//! stopping the job. No write lock on Docker is needed for read-only inspections.
use crate::{
    db::Database,
    state::AppState,
    tasks::{self, Control},
};
use anyhow::{Result, ensure};
use futures_util::{StreamExt, stream};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    fmt::Write,
    time::{Duration, Instant},
};

const HOUR: &str = "docker_image_check_utc_hour";
const LAST_DAY: &str = "docker_image_check_day";

fn hour(db: &Connection) -> Result<Option<u8>> {
    let value: Option<String> = db
        .query_row("SELECT value FROM settings WHERE key=?1", [HOUR], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(value
        .and_then(|text| text.parse::<u8>().ok())
        .filter(|h| *h < 24))
}

pub(crate) fn configure(db: &Database, utc_hour: i32) -> Result<()> {
    ensure!((-1..=23).contains(&utc_hour), "invalid UTC hour");
    db.set_setting(HOUR, &utc_hour.to_string())
}

pub(crate) fn status(db: &Database, known: Option<i64>) -> Result<Value> {
    let (schedule, task) = db.with_conn(|c| {
        let row = c
            .query_row(
                "SELECT id,status,created_at,finished_at,
                        CASE WHEN id=?1 AND status!='running' THEN NULL ELSE output END
                 FROM tasks WHERE package='docker:images' AND action='image.check'
                 ORDER BY id DESC LIMIT 1",
                [known],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .optional()?;
        Ok((hour(c)?, row))
    })?;
    let mut data = json!({"hour":schedule});
    if let Some((id, state, created_at, finished_at, log)) = task {
        let Some(log) = log else {
            data["unchanged"] = json!(id);
            return Ok(data);
        };
        let (cancellable, cancelling) = tasks::flags(id);
        let mut total = 0usize;
        let mut results = Vec::new();
        let mut error = None;
        for line in log.lines() {
            if let Some(amount) = line.strip_prefix("[images] ") {
                total = amount.parse().unwrap_or_default();
            } else if let Some(row) = line.strip_prefix("[image] ") {
                results.push(serde_json::from_str::<Value>(row)?);
            } else if let Some(reason) = line.strip_prefix("[error] ") {
                error = Some(reason);
            }
        }
        data["task"] = json!({"id":id,"status":state,"created_at":created_at,"finished_at":finished_at,
            "total":total,"results":results,"cancellable":cancellable,"cancelling":cancelling,"error":error});
    }
    Ok(data)
}

pub(crate) fn scheduled(state: &AppState, minute: i64) -> Result<()> {
    if minute.rem_euclid(60) == 0 {
        start(state, Some(minute))?;
    }
    Ok(())
}

// Reserve the daily slot and the task together. A simultaneous manual request
// observes the same task ID and never issues a second registry scan.
fn reserve(c: &Connection, scheduled: Option<i64>) -> Result<Option<(i64, bool)>> {
    let tx = c.unchecked_transaction()?;
    if let Some(minute) = scheduled {
        let Some(hour) = hour(&tx)? else {
            return Ok(None);
        };
        if i64::from(hour) != minute.div_euclid(60).rem_euclid(24) {
            return Ok(None);
        }
        let day = minute.div_euclid(1440);
        let changed = tx.execute(
            "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,unixepoch())
             ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
             WHERE CAST(settings.value AS INTEGER) < CAST(excluded.value AS INTEGER)",
            params![LAST_DAY, day.to_string()],
        )?;
        if changed == 0 {
            return Ok(None);
        }
    }
    let active: Option<i64> = tx
        .query_row(
            "SELECT id FROM tasks WHERE package='docker:images' AND action='image.check'
             AND status='running' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let id = match active {
        Some(id) => id,
        None => {
            tx.execute(
                "INSERT INTO tasks (package,action,target,status,output,created_at)
                 VALUES ('docker:images','image.check','containers','running','',?1)",
                [Timestamp::now().as_second()],
            )?;
            tx.last_insert_rowid()
        }
    };
    tx.commit()?;
    Ok(Some((id, active.is_none())))
}

pub(crate) fn start(state: &AppState, scheduled: Option<i64>) -> Result<Option<i64>> {
    let Some((id, created)) = state.db.with_conn(|c| reserve(c, scheduled))? else {
        return Ok(None);
    };
    if created {
        let state = state.clone();
        tokio::spawn(async move {
            let mut log = String::new();
            let status = match execute(&state, id, &mut log).await {
                Ok(status) => status,
                Err(err) => {
                    let _ = writeln!(
                        log,
                        "[error] {}",
                        err.to_string().replace(['\n', '\r'], " ")
                    );
                    "failed"
                }
            };
            if let Err(err) = state.db.with_conn(|c| {
                c.execute(
                    "UPDATE tasks SET status=?1,output=?2,finished_at=unixepoch()
                     WHERE id=?3 AND status='running'",
                    params![status, log, id],
                )?;
                Ok(())
            }) {
                tracing::error!("finish Docker image check {id}: {err}");
            }
        });
    }
    Ok(Some(id))
}

async fn execute(state: &AppState, id: i64, log: &mut String) -> Result<&'static str> {
    let mut control = Control::register(id)?;
    let compose = state.layout.docker_dir.join("compose");
    let mut rows = tokio::select! {
        biased;
        _ = control.requested() => return Ok("cancelled"),
        rows = crate::docker::list("containers", &compose) => rows?,
    };
    crate::docker::protect(&state.layout, "containers", &mut rows)?;
    rows.retain(|row| row["Protected"] != true);
    let total = rows.len();
    writeln!(log, "[images] {total}")?;
    let publish = |value: &str| {
        state.db.with_conn(|c| {
            let updated = c.execute(
                "UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",
                params![value, id],
            )?;
            ensure!(updated == 1, "image check interrupted");
            Ok(())
        })
    };
    publish(log)?;
    if total == 0 {
        return Ok("success");
    }
    // Resolve the node's Docker context and API version once per inventory.
    let engine = tokio::select! {
        biased;
        _ = control.requested() => return Ok("cancelled"),
        result = super::Engine::connect() => result?,
    };
    let shared = &engine;
    let mut results = stream::iter(rows)
        .map(|row| async move {
            let target = row["ID"].as_str().unwrap_or_default();
            let mut result = super::container(target, Some(shared))
                .await
                .unwrap_or_else(|_| json!({"id":target,"state":"failed"}));
            result["name"] = row["Names"].clone();
            result
        })
        .buffer_unordered(3);
    let mut done = 0;
    let mut failures = 0;
    let mut last = Instant::now();
    loop {
        let row = tokio::select! {
            biased;
            _ = control.requested() => return Ok("cancelled"),
            row = results.next() => row,
        };
        let Some(result) = row else { break };
        done += 1;
        if !matches!(
            result["state"].as_str(),
            Some("version" | "changed" | "current" | "pinned")
        ) {
            failures += 1;
        }
        writeln!(log, "[image] {result}")?;
        writeln!(log, "[progress] {}", done * 100 / total)?;
        if last.elapsed() >= Duration::from_millis(800) {
            publish(log)?;
            last = Instant::now();
        }
    }
    if failures == 0 {
        Ok("success")
    } else if failures == total {
        Ok("failed")
    } else {
        Ok("partial")
    }
}
