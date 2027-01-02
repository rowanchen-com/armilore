//! Issue, persist and deploy as distinct phases of the same observable panel task.
use super::{client, deployment};
use crate::state::AppState;
use anyhow::{Result, ensure};
use jiff::Timestamp;
use rusqlite::{Connection, params};

pub(crate) struct Job {
    id: i64,
    order: i64,
    deploy: Option<i64>,
}

/// Time at which a successfully issued certificate becomes eligible. For short-lived
/// certificates, never renew earlier than halfway through their validity period.
pub(crate) fn eligible_at(start: i64, end: i64, lead_days: i64, attempted: i64) -> Option<i64> {
    if end <= 0 {
        return None;
    }
    let threshold = end.saturating_sub(lead_days.clamp(7, 60) * 86400);
    let halfway = if start > 0 && start < end {
        start + (end - start) / 2
    } else {
        0
    };
    Some(threshold.max(halfway).max(attempted.saturating_add(21600)))
}

pub(crate) fn recover(state: &AppState) -> Result<()> {
    super::dns::accounts::seal_legacy(state)?;
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE acme_orders SET status=CASE WHEN status='deploying' THEN 'deploy_error' ELSE 'error' END,
             manual_json='',last_error='Interrupted by panel restart', updated_at=?1 WHERE status IN ('issuing','deploying')",
            [Timestamp::now().as_second()],
        )?;
        Ok(())
    })
}

/// Caller owns the transaction. Never start a worker until both records are committed.
pub(crate) fn reserve(
    c: &Connection,
    order: i64,
    expected: i64,
    deployment_only: bool,
) -> Result<Job> {
    let (certificate, domains, status, last): (i64, String, String, i64) = c.query_row(
        "SELECT certificate_id, domains_json, status, last_task_id FROM acme_orders WHERE id=?1",
        [order],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )?;
    ensure!(
        last == expected && !matches!(status.as_str(), "issuing" | "deploying" | "waiting_dns"),
        "order changed or is already running"
    );
    let now = Timestamp::now().as_second();
    let (action, phase) = if deployment_only {
        let present: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM certificates WHERE id=?1 AND source='acme' AND not_before<=?2 AND not_after>?2)",
            params![certificate, now],
            |r| r.get(0),
        )?;
        ensure!(present, "no unexpired certificate to deploy");
        ("acme.deploy", "deploying")
    } else {
        ("acme.issue", "issuing")
    };
    let names: Vec<String> = serde_json::from_str(&domains)?;
    let label = names.join(", ");
    c.execute(
        "INSERT INTO tasks(action,target,status,created_at) VALUES(?1,?2,'running',?3)",
        params![action, label, now],
    )?;
    let id = c.last_insert_rowid();
    c.execute(
        "UPDATE acme_orders SET status=?2, last_task_id=?3, last_error='', updated_at=?4,
         last_attempt_at=CASE WHEN ?2='issuing' THEN ?4 ELSE last_attempt_at END WHERE id=?1",
        params![order, phase, id, now],
    )?;
    Ok(Job {
        id,
        order,
        deploy: deployment_only.then_some(certificate),
    })
}

/// Only record stage names and public resource identifiers, never challenge credentials.
pub(super) fn stage(state: &AppState, id: i64, name: &str, detail: &str) {
    let line = format!("[acme {}] {name} {detail}\n", Timestamp::now().as_second());
    if let Err(err) = state.db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
            params![id, line],
        )?;
        Ok(())
    }) {
        tracing::warn!("ACME task #{id} progress unavailable: {err}");
    }
}

pub(crate) fn dispatch(state: &AppState, job: Job) -> i64 {
    let id = job.id;
    let state = state.clone();
    tokio::spawn(async move {
        // Serialize challenges sharing an account, DNS record or webroot.
        stage(&state, id, "queued", "");
        let _lease = crate::ops::lock_resource("acme").await;
        let result = async {
            let certificate = match job.deploy {
                Some(id) => id,
                None => match client::issue(&state, job.order, id).await? {
                    Some(cid) => cid,
                    None => return Ok("[acme] waiting_dns\n".to_string()),
                },
            };
            stage(&state, id, "deploying", &format!("#{certificate}"));
            let count = deployment::deploy(&state, job.order, certificate, id).await?;
            Ok::<_, anyhow::Error>(format!(
                "[acme {}] complete #{certificate} · {count}",
                Timestamp::now().as_second()
            ))
        }
        .await;
        let keep_txt = result.as_ref().is_err_and(|e| e.is::<client::PendingTxt>());
        let success = result.is_ok();
        let message = result.unwrap_or_else(|err| format!("{err:#}").chars().take(4096).collect());
        let now = Timestamp::now().as_second();
        if let Err(err) = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "UPDATE acme_orders SET status=CASE WHEN (?3 OR ?7) AND manual_json<>'' AND status='issuing' THEN 'waiting_dns' WHEN ?3 THEN 'valid'
                 WHEN status='deploying' THEN 'deploy_error' ELSE 'error' END,
                 manual_json=CASE WHEN ?3 OR ?7 THEN manual_json ELSE '' END,
                 last_error=CASE WHEN ?3 THEN '' ELSE ?4 END,
                 last_attempt_at=CASE WHEN ?6 THEN last_attempt_at ELSE ?5 END, updated_at=?5
                 WHERE id=?1 AND last_task_id=?2",
                params![job.order, id, success, message, now, job.deploy.is_some(),keep_txt],
            )?;
            tx.execute(
                "UPDATE tasks SET status=?2,output=output||?3,finished_at=?4 WHERE id=?1 AND status='running'",
                params![id, if success { "success" } else { "failed" }, message, now],
            )?;
            tx.commit()?;
            Ok(())
        }) {
            tracing::error!("could not finalize ACME task #{id}: {err}");
        }
    });
    id
}

pub(crate) fn renew_due(state: &AppState) -> Result<usize> {
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        let due = {
            let mut stmt = c.prepare(
                "SELECT o.id,o.last_task_id,cert.not_before,cert.not_after,o.renew_before_days,o.last_attempt_at,
                        o.status='deploy_error' AND cert.bound_panel=1 AND t.action='acme.issue'
                          AND o.updated_at<=?1-3600 AND cert.not_before<=?1 AND cert.not_after>?1
                 FROM acme_orders o JOIN certificates cert ON cert.id=o.certificate_id
                 LEFT JOIN tasks t ON t.id=o.last_task_id
                 WHERE o.auto_renew=1 AND o.challenge_type<>'manual_dns01' AND cert.source='acme' AND o.status NOT IN ('issuing','deploying')
                 ORDER BY cert.not_after,o.id",
            )?;
            let rows = stmt.query_map([now], |r| {
                let time = eligible_at(r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?);
                let retry = r.get::<_, Option<bool>>(6)?.unwrap_or_default();
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, time, retry))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut count=0;
        for (order, last, time, retry) in due {
            // A restart during deployment must not strand a freshly issued
            // panel certificate for months. Retry once without contacting the CA.
            let renew = time.is_some_and(|t| t <= now);
            if !renew && !retry {
                continue;
            }
            let tx = c.unchecked_transaction()?;
            match reserve(&tx, order, last, !renew) {
                Ok(job) => {
                    tx.commit()?;
                    dispatch(state, job);
                    count+=1;
                }
                Err(err) => tracing::warn!("ACME renewal skipped for order #{order}: {err}"),
            }
        }
        Ok(count)
    })
}
