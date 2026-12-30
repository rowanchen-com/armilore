//! History is permanent unless an administrator opts into retention. Use the
//! resolution time so a long-running incident is not lost just as it closes.
use crate::db::Database;
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};

pub(crate) const MAX_DAYS: i64 = 3650;
pub(crate) const BATCH: usize = 500;

pub(crate) fn policy(c: &Connection) -> Result<i64> {
    let raw: Option<String> = c
        .query_row(
            "SELECT value FROM settings WHERE key='alert_retention_days'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let days = raw.map(|s| s.parse::<i64>()).transpose()?.unwrap_or(0);
    ensure!((0..=MAX_DAYS).contains(&days), "invalid alert retention");
    Ok(days)
}

pub(crate) fn cutoff(days: i64) -> i64 {
    jiff::Timestamp::now().as_second() - days * 86400
}

// Only final receipts can cascade. Pending deliveries and unresolved failures
// remain accessible even if another channel has already received recovery.
pub(crate) fn candidates(c: &Connection, before: i64) -> Result<(Vec<i64>, bool)> {
    let mut stmt = c.prepare_cached(
        "SELECT a.id FROM alert_events a WHERE a.resolved_at<=?1
           AND NOT EXISTS(SELECT 1 FROM notification_deliveries d
             WHERE d.alert_id=a.id AND d.state NOT IN ('delivered','retired'))
           ORDER BY a.resolved_at,a.id LIMIT ?2",
    )?;
    let mut ids = stmt
        .query_map(params![before, BATCH + 1], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = ids.len() > BATCH;
    ids.truncate(BATCH);
    Ok((ids, more))
}

pub(crate) fn remove(c: &rusqlite::Transaction<'_>, ids: &[i64]) -> Result<()> {
    // Pruning a newer delivery must not make a stale failure eligible for redrive.
    let mut mark = c.prepare_cached(
        "UPDATE notification_deliveries SET superseded=1 WHERE id IN (
            SELECT older.id FROM notification_deliveries newer JOIN notification_deliveries older
            ON older.alert_key=newer.alert_key AND older.channel_id=newer.channel_id AND older.id<newer.id
            WHERE newer.alert_id=?1 AND newer.state='delivered' AND older.state='failed' AND older.superseded=0)",
    )?;
    let mut delete =
        c.prepare_cached("DELETE FROM alert_events WHERE id=?1 AND resolved_at IS NOT NULL")?;
    for id in ids {
        mark.execute([id])?;
        ensure!(delete.execute([id])? == 1, "alert history changed");
    }
    Ok(())
}

fn prune_batch(db: &Database) -> Result<bool> {
    let result = db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let days = policy(&tx)?;
        if days == 0 {
            return Ok(None);
        }
        let before = cutoff(days);
        let (ids, more) = candidates(&tx, before)?;
        if ids.is_empty() {
            return Ok(None);
        }
        remove(&tx, &ids)?;
        tx.commit()?;
        Ok(Some((before, ids.len(), more)))
    })?;
    let Some((before, count, more)) = result else {
        return Ok(false);
    };
    db.log_operation(
        "monitor",
        "prune_alerts",
        &format!("through={before} count={count}"),
        "system",
        "",
        "success",
    );
    Ok(more)
}

// Share the six-hour metric maintenance cadence. Release the DB lock between
// batches and recheck the policy so an administrator can stop a large cleanup.
pub(in crate::telemetry) fn schedule(db: Database) {
    tokio::task::spawn_blocking(move || {
        for _ in 0..20 {
            match prune_batch(&db) {
                Ok(true) => std::thread::yield_now(),
                Ok(false) => break,
                Err(err) => {
                    tracing::error!("alert retention failed: {err}");
                    break;
                }
            }
        }
    });
}
