//! Shared administrator-owned destinations. Only a public origin is shown to
//! editors. The full URL and optional bearer credential are always replaced together.
mod delivery;
mod providers;
mod smtp;
pub(crate) use delivery::test;
pub(crate) use delivery::{receipt, redrive, start};

use crate::{config::Layout, credentials::Store, http_client::public_endpoint};
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Destination {
    #[serde(default)]
    kind: providers::Kind,
    #[serde(default)]
    template: String,
    #[serde(default)]
    signing_key: String,
    #[serde(default)]
    recipient: String,
    #[serde(default)]
    sender: String,
    url: String,
    #[serde(default)]
    token: String,
}

impl Destination {
    fn endpoint(&self) -> Result<url::Url> {
        let url = if self.kind == providers::Kind::Smtp {
            public_endpoint(&format!("https://{}", self.url))?
        } else {
            public_endpoint(&self.url)?
        };
        self.validate_options(&url)?;
        ensure!(
            url.scheme() == "https",
            "notification channels require HTTPS"
        );
        ensure!(
            self.token.len() <= 4096
                && !self.token.chars().any(char::is_control)
                && (self.kind == providers::Kind::Smtp
                    || self.token.bytes().all(|c| c.is_ascii_graphic())),
            "invalid bearer token"
        );
        Ok(url)
    }

    fn unlock(layout: &Layout, channel: i64, sealed: &str) -> Result<Self> {
        let raw = Store::Schedule.open(layout, channel, "channel", sealed)?;
        Ok(serde_json::from_str(&raw)?)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Channel {
    id: Option<i64>,
    revision: Option<i64>,
    name: String,
    destination: Option<Destination>,
}

pub(crate) fn channels(c: &Connection) -> Result<Vec<Value>> {
    let mut stmt = c.prepare(
        "SELECT c.id,c.name,c.origin,c.revision,
           (SELECT count(*) FROM schedule_notices n WHERE n.channel_id=c.id) +
           (SELECT count(*) FROM alert_subscriptions a WHERE a.channel_id=c.id)
         FROM notification_channels c ORDER BY c.name,c.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(json!({
            "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"origin":r.get::<_,String>(2)?,
            "revision":r.get::<_,i64>(3)?,"subscribers":r.get::<_,i64>(4)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn retire(c: &Connection, channel: i64) -> Result<()> {
    ensure!(!c.query_row("SELECT EXISTS(
        SELECT 1 FROM notification_deliveries WHERE channel_id=?1 AND state='sending'
        UNION ALL SELECT 1 FROM notification_deliveries d JOIN alert_events e ON d.alert_id=e.id
          JOIN alert_subscriptions s ON s.rule_id=e.rule_id
          WHERE s.channel_id=?1 AND e.resolved_at IS NULL AND d.state='sending'
        UNION ALL SELECT 1 FROM schedule_notices n JOIN schedule_runs r ON n.schedule_id=r.schedule_id
        JOIN tasks t ON t.id=r.task_id WHERE n.channel_id=?1 AND t.status='running'
    )",[channel],|r| r.get::<_,bool>(0))?, "channel in use by a running task");
    c.execute("UPDATE notification_deliveries SET state='retired',detail='replaced',updated_at=unixepoch()
        WHERE state IN ('queued','failed') AND (channel_id=?1 OR alert_id IN
          (SELECT e.id FROM alert_events e JOIN alert_subscriptions s ON e.rule_id=s.rule_id
           WHERE s.channel_id=?1 AND e.resolved_at IS NULL))",[channel])?;
    c.execute(
        "UPDATE alert_events SET resume_pending=0,resolved_at=max(raised_at,unixepoch()),reason='changed'
        WHERE resolved_at IS NULL AND rule_id IN (SELECT rule_id FROM alert_subscriptions WHERE channel_id=?1)",
        [channel],
    )?;
    c.execute(
        "UPDATE alert_rules SET revision=revision+1 WHERE id IN (SELECT rule_id FROM alert_subscriptions WHERE channel_id=?1)",
        [channel],
    )?;
    c.execute(
        "UPDATE schedule_notices SET streak=0 WHERE channel_id=?1",
        [channel],
    )?;
    Ok(())
}

pub(crate) fn save(c: &Connection, layout: &Layout, req: &Channel) -> Result<(i64, i64)> {
    let name = req.name.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 80 && !name.chars().any(char::is_control),
        "invalid notification channel name"
    );
    let tx = c.unchecked_transaction()?;
    ensure!(
        !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM notification_channels
        WHERE name=?1 AND id<>coalesce(?2,0))",
            params![name, req.id],
            |r| r.get::<_, bool>(0)
        )?,
        "notification channel name already exists"
    );
    let id = if let Some(id) = req.id {
        ensure!(
            tx.execute(
                "UPDATE notification_channels SET name=?1,revision=revision+1
            WHERE id=?2 AND revision=?3",
                params![name, id, req.revision]
            )? == 1,
            "notification channel changed; refresh before saving"
        );
        if req.destination.is_some() {
            retire(&tx, id)?;
        }
        id
    } else {
        ensure!(
            req.destination.is_some(),
            "missing notification destination"
        );
        tx.execute(
            "INSERT INTO notification_channels(name,origin,secret) VALUES(?1,'','')",
            [name],
        )?;
        tx.last_insert_rowid()
    };
    if let Some(dest) = &req.destination {
        let url = dest.endpoint()?;
        let origin = if dest.kind == providers::Kind::Smtp {
            format!("smtp+tls://{}", dest.url)
        } else {
            url.origin().ascii_serialization()
        };
        let secret = Store::Schedule.seal(layout, id, "channel", &serde_json::to_string(dest)?)?;
        tx.execute(
            "UPDATE notification_channels SET origin=?1,secret=?2 WHERE id=?3",
            params![origin, secret, id],
        )?;
    }
    let revision = tx.query_row(
        "SELECT revision FROM notification_channels WHERE id=?1",
        [id],
        |r| r.get::<_, i64>(0),
    )?;
    tx.commit()?;
    Ok((id, revision))
}

pub(crate) fn remove(c: &Connection, id: i64, revision: i64) -> Result<()> {
    let tx = c.unchecked_transaction()?;
    ensure!(
        !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM schedule_notices WHERE channel_id=?1 UNION ALL SELECT 1 FROM alert_subscriptions WHERE channel_id=?1)",
            [id],
            |r| r.get::<_, bool>(0)
        )?,
        "unlink the notification channel from schedules and alert rules first"
    );
    retire(&tx, id)?;
    ensure!(
        tx.execute(
            "DELETE FROM notification_channels WHERE id=?1 AND revision=?2",
            params![id, revision]
        )? == 1,
        "notification channel changed; refresh before deleting"
    );
    tx.commit()?;
    Ok(())
}

pub(crate) fn check_channel(
    c: &Connection,
    layout: &Layout,
    id: i64,
    revision: i64,
) -> Result<bool> {
    use rusqlite::OptionalExtension;
    let Some(secret) = c
        .query_row(
            "SELECT secret FROM notification_channels WHERE id=?1 AND revision=?2",
            params![id, revision],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    else {
        return Ok(false);
    };
    Destination::unlock(layout, id, &secret)?.endpoint()?;
    Ok(true)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Rule {
    mode: String,
    channel_id: Option<i64>,
    revision: Option<i64>,
    threshold: Option<i64>,
}

// The rule change and cancellation share the schedule editor's transaction.
// No queued or failed receipt may outlive the subscription it was created for.
fn retire_schedule(c: &Connection, schedule: i64) -> Result<()> {
    ensure!(
        !c.query_row(
            "SELECT EXISTS(SELECT 1 FROM notification_deliveries
          WHERE schedule_id=?1 AND state='sending')",
            [schedule],
            |r| r.get::<_, bool>(0)
        )?,
        "notification is being sent; try saving again shortly"
    );
    c.execute("UPDATE notification_deliveries SET state='retired',detail='replaced',updated_at=unixepoch()
        WHERE schedule_id=?1 AND state IN ('queued','failed')",[schedule])?;
    Ok(())
}

impl Rule {
    pub(crate) fn apply(&self, c: &Connection, layout: &Layout, schedule: i64) -> Result<()> {
        if self.mode == "off" {
            if c.execute(
                "DELETE FROM schedule_notices WHERE schedule_id=?1",
                [schedule],
            )? > 0
            {
                retire_schedule(c, schedule)?;
            }
            return Ok(());
        }
        let threshold = match self.mode.as_str() {
            "success" | "both" => 1,
            "failed" | "incident" => self.threshold.unwrap_or(1),
            _ => anyhow::bail!("invalid notification policy"),
        };
        ensure!(
            (1..=100).contains(&threshold),
            "failure threshold must be between 1 and 100"
        );
        let (Some(id), Some(revision)) = (self.channel_id, self.revision) else {
            anyhow::bail!("select a notification channel");
        };
        ensure!(
            check_channel(c, layout, id, revision)?,
            "notification channel changed; select it again"
        );
        let changed = c.execute("INSERT INTO schedule_notices(schedule_id,channel_id,mode,threshold)
             VALUES(?1,?2,?3,?4) ON CONFLICT(schedule_id) DO UPDATE SET
             channel_id=excluded.channel_id,mode=excluded.mode,threshold=excluded.threshold,streak=0
             WHERE channel_id<>excluded.channel_id OR mode<>excluded.mode OR threshold<>excluded.threshold",
             params![schedule,id,self.mode,threshold])?;
        if changed > 0 {
            retire_schedule(c, schedule)?;
        }
        Ok(())
    }
}
