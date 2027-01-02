//! One open incident per rule and target. Only durable state transitions and
//! new extremes write to SQLite. A sampling gap starts a fresh confirmation window.
pub(crate) mod databases;
pub(crate) mod health;
mod readings;
pub(crate) mod retention;
pub(crate) mod rules;
pub(crate) mod websites;

use super::{MetricSample, Snapshot};
use crate::db::Database;
use readings::Readings;
use rules::{Rule, Source};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::BTreeMap,
    sync::{Arc, RwLock},
};

#[derive(Clone, Serialize)]
pub(crate) struct Observation {
    pub target: String,
    pub value: f64,
    pub matched: bool,
    pub samples: i64,
    pub active: bool,
    pub time: i64,
    #[serde(skip)]
    recent: Vec<(i64, f64)>,
}

impl Observation {
    fn evidence(&self) -> String {
        json!({"count":self.samples,"points":self.recent}).to_string()
    }
}

type Key = (i64, i64, String);
type Window = BTreeMap<Key, Observation>;

#[derive(Clone)]
struct Series {
    window: Arc<RwLock<Arc<Window>>>,
    started: std::time::Instant,
}

impl Default for Series {
    fn default() -> Self {
        Self {
            window: Arc::default(),
            started: std::time::Instant::now(),
        }
    }
}

#[derive(Default, Clone)]
pub(crate) struct Tracker {
    host: Series,
    apps: Series,
    containers: Series,
    services: Series,
    databases: Series,
    websites: Series,
}

struct Batch<'a> {
    source: Source,
    rules: Vec<Rule>,
    host: &'a str,
    time: i64,
    readings: Readings,
}

impl Tracker {
    fn series(&self, source: Source) -> &Series {
        match source {
            Source::Host => &self.host,
            Source::Applications => &self.apps,
            Source::Containers => &self.containers,
            Source::Services => &self.services,
            Source::Databases => &self.databases,
            Source::Websites => &self.websites,
        }
    }
    pub(crate) fn unobserved(
        &self,
        metric: &str,
        id: i64,
        revision: i64,
        target: String,
        raised: i64,
    ) -> bool {
        let source = Source::of(metric);
        let now = jiff::Timestamp::now().as_second();
        let grace = 2 * source.interval() as i64;
        let series = self.series(source);
        if series.started.elapsed().as_secs() < grace as u64 || now.saturating_sub(raised) < grace {
            return false;
        }
        let Ok(window) = series.window.read() else {
            return false;
        };
        window
            .get(&(id, revision, target))
            .is_none_or(|obs| now.saturating_sub(obs.time) > grace)
    }

    pub(crate) fn observations(&self, rule: &Rule) -> Vec<Observation> {
        let Ok(window) = self.series(rule.source()).window.read() else {
            return Vec::new();
        };
        let now = jiff::Timestamp::now().as_second();
        let grace = 2 * rule.source().interval() as i64;
        window
            .range((rule.id, rule.revision, String::new())..)
            .take_while(|((id, revision, _), _)| *id == rule.id && *revision == rule.revision)
            .filter(|(_, obs)| {
                obs.samples > 0 && (0..=grace).contains(&now.saturating_sub(obs.time))
            })
            .map(|(_, obs)| obs.clone())
            .collect()
    }

    pub(super) fn sample(
        &self,
        db: &Database,
        snap: &Snapshot,
        sample: &MetricSample,
        elapsed: f64,
    ) {
        let rules = match Self::rules(db, Source::Host) {
            Ok(rules) => rules,
            Err(error) => {
                tracing::error!("load host alerts: {error}");
                Vec::new()
            }
        };
        let readings = if rules.is_empty() {
            Readings::default()
        } else {
            let inodes = rules.iter().any(|r| r.metric == "disk_inode");
            let mut readings = Readings::sample(snap, sample, inodes);
            if rules.iter().any(|r| {
                matches!(
                    r.metric.as_str(),
                    "panel_login" | "login_failure" | "password_change" | "backup_failure"
                )
            }) && let Err(error) = db.with_conn(|c| readings.recent_events(c, sample.time))
            {
                tracing::warn!("event readings unavailable: {error}");
            }
            readings
        };
        self.process(
            db,
            Batch {
                source: Source::Host,
                rules,
                host: &snap.host.hostname,
                time: sample.time,
                readings,
            },
            elapsed <= 8.0,
        );
    }

    fn rules(db: &Database, source: Source) -> anyhow::Result<Vec<Rule>> {
        db.with_conn(|c| {
            Ok(rules::list(c, true)?
                .into_iter()
                .filter(|r| r.source() == source)
                .collect())
        })
    }

    fn process(&self, db: &Database, batch: Batch<'_>, continuous: bool) {
        let series = self.series(batch.source);
        let grace = 2 * batch.source.interval() as i64;
        if let Err(error) = series.collect(db, batch, continuous) {
            tracing::error!("evaluate alerts: {error}");
            series.publish(Window::new(), grace);
        }
    }
}

impl Series {
    // Preserve only the last-seen time of active targets for the grace period.
    // A skipped probe always breaks consecutive hits, including on a DB error.
    fn publish(&self, mut next: Window, grace: i64) {
        let Ok(mut window) = self.window.write() else {
            return;
        };
        let now = jiff::Timestamp::now().as_second();
        for (key, obs) in window.iter() {
            if obs.active
                && (0..=grace).contains(&now.saturating_sub(obs.time))
                && !next.contains_key(key)
            {
                let mut missing = obs.clone();
                missing.samples = 0;
                missing.recent.clear();
                next.insert(key.clone(), missing);
            }
        }
        *window = Arc::new(next);
    }

    fn collect(&self, db: &Database, batch: Batch<'_>, continuous: bool) -> anyhow::Result<()> {
        let Batch {
            source,
            rules,
            host,
            time,
            mut readings,
        } = batch;
        let mut next = Window::new();
        let grace = 2 * source.interval() as i64;
        if rules.is_empty() {
            self.publish(next, grace);
            return Ok(());
        }
        let max_gap = (source.interval() * 3).div_ceil(2) as i64;
        let previous = self
            .window
            .read()
            .ok()
            .filter(|_| continuous)
            .map(|w| Arc::clone(&w));
        db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            health::reconcile(&tx, source, &rules, &mut readings, time)?;
            for rule in rules {
                // Revalidate the revision after probing. Editing the destination
                // must invalidate pre-edit samples and pending triggers.
                let Some(muted) = silence_state(&tx, &rule)? else {
                    continue;
                };
                for (target, &value) in readings.matching(&rule.metric, &rule.target) {
                    let key = (rule.id, rule.revision, target.clone());
                    let matched = rule.matches(value);
                    let prior = previous.as_ref().and_then(|w| w.get(&key)).filter(|obs| {
                        obs.samples > 0
                            && obs.matched == matched
                            && obs.time < time
                            && time.saturating_sub(obs.time) <= max_gap
                    });
                    let samples = prior.map_or(1, |obs| obs.samples.saturating_add(1));
                    // Keep the last 12 samples of a pending transition. Persist it
                    // atomically with the event, never on every sampler tick.
                    let mut recent = prior.map(|obs| obs.recent.clone()).unwrap_or_default();
                    if recent.len() == 12 {
                        recent.remove(0);
                    }
                    recent.push((time, value));
                    let mut obs = Observation {
                        recent,
                        target: target.clone(),
                        value,
                        matched,
                        samples,
                        active: false,
                        time,
                    };
                    obs.active = evaluate(&tx, &rule, &obs, host, muted)?;
                    if obs.active == matched {
                        obs.recent.clear();
                    }
                    next.insert(key, obs);
                }
            }
            tx.commit()?;
            // Publish before releasing the connection used by manual retirement.
            self.publish(next, grace);
            Ok(())
        })
    }
}

fn silence_state(c: &Connection, rule: &Rule) -> rusqlite::Result<Option<bool>> {
    c.prepare_cached(
        "SELECT silence_until>unixepoch() FROM alert_rules WHERE id=?1 AND revision=?2 AND enabled=1",
    )?.query_row(params![rule.id,rule.revision],|r|r.get(0)).optional()
}

struct Incident {
    id: i64,
    raised: i64,
    extreme: f64,
    ack: bool,
    last: Option<i64>,
    reminders: i64,
    silenced: bool,
    resume_pending: bool,
}

fn evaluate(
    c: &Connection,
    rule: &Rule,
    obs: &Observation,
    host: &str,
    muted: bool,
) -> anyhow::Result<bool> {
    let opened = c
        .prepare_cached(
            "SELECT id,raised_at,coalesce(extreme,value),ack_at IS NOT NULL,last_notified,reminders,silenced,resume_pending
        FROM alert_events WHERE rule_id=?1 AND target=?2 AND resolved_at IS NULL",
        )?
        .query_row(params![rule.id, obs.target], |r| {
            Ok(Incident {
                id: r.get(0)?,
                raised: r.get(1)?,
                extreme: r.get(2)?,
                ack: r.get(3)?,
                last: r.get(4)?,
                reminders: r.get(5)?,
                silenced:r.get(6)?,
                resume_pending:r.get(7)?,
            })
        })
        .optional()?;
    let Some(mut incident) = opened else {
        if !obs.matched || obs.samples < rule.hits {
            return Ok(false);
        }
        c.execute(
            "INSERT INTO alert_events(rule_id,name,metric,target,operator,value,extreme,
                                      threshold,raised_at,trigger_samples,silenced,resume_pending)
             VALUES(?1,?2,?3,?4,?5,?6,?6,?7,?8,?9,?10,?10)",
            params![
                rule.id,
                rule.name,
                rule.metric,
                obs.target,
                rule.operator,
                obs.value,
                rule.threshold,
                obs.time,
                obs.evidence(),
                muted,
            ],
        )?;
        if muted {
            return Ok(true);
        }
        let new = Incident {
            id: c.last_insert_rowid(),
            raised: obs.time,
            extreme: obs.value,
            ack: false,
            last: None,
            reminders: 0,
            silenced: false,
            resume_pending: false,
        };
        new.notify(c, rule, obs, host, "firing")?;
        return Ok(true);
    };
    if !obs.matched {
        if obs.samples < rule.clear_hits {
            return Ok(true);
        }
        c.execute(
            "UPDATE alert_events SET resolved_at=max(raised_at,?1),resolved_value=?2,
                reason='recovered',resume_pending=0,recovery_samples=?4 WHERE id=?3",
            params![obs.time, obs.value, incident.id, obs.evidence()],
        )?;
        stop_reminders(c, incident.id)?;
        incident.notify(c, rule, obs, host, "recovered")?;
        return Ok(false);
    }
    let worse = match rule.operator.as_str() {
        "gt" | "gte" => obs.value > incident.extreme,
        _ => obs.value < incident.extreme,
    };
    if worse {
        incident.extreme = obs.value;
        c.execute(
            "UPDATE alert_events SET extreme=?1 WHERE id=?2",
            params![obs.value, incident.id],
        )?;
    }
    if muted {
        return Ok(true);
    }
    if incident.resume_pending && !incident.ack {
        // Only a new failing observation may restart notifications. Missing
        // readings and partially confirmed recoveries must not release old data.
        incident.notify(c, rule, obs, host, "firing")?;
        c.execute(
            "UPDATE alert_events SET resume_pending=0 WHERE id=?1",
            [incident.id],
        )?;
        return Ok(true);
    }
    if !incident.ack
        && rule.repeat_minutes > 0
        && incident.reminders < rule.repeat_limit
        && incident
            .last
            .is_some_and(|last| obs.time.saturating_sub(last) >= rule.repeat_minutes * 60)
    {
        incident.notify(c, rule, obs, host, "reminder")?;
    }
    Ok(true)
}

/// Close without recording a recovery reading or sending a false recovery.
pub(crate) fn close_absent(c: &Connection, id: i64, reason: &str) -> rusqlite::Result<bool> {
    let changed = c.execute(
        "UPDATE alert_events SET resolved_at=max(raised_at,unixepoch()),reason=?2,resume_pending=0
         WHERE id=?1 AND resolved_at IS NULL AND NOT EXISTS(
           SELECT 1 FROM notification_deliveries WHERE alert_id=?1 AND state='sending')",
        params![id, reason],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    c.execute(
        "UPDATE notification_deliveries SET state='retired',detail='gone',updated_at=unixepoch(),next_at=0
         WHERE alert_id=?1 AND state IN ('queued','failed')",[id],
    )?;
    Ok(true)
}

pub(crate) fn stop_reminders(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute("UPDATE notification_deliveries SET state='retired',detail='ended',updated_at=unixepoch(),next_at=0
            WHERE alert_id=?1 AND event='reminder' AND state IN ('queued','failed')",[id])?;
    Ok(())
}

impl Incident {
    fn notify(
        &self,
        c: &Connection,
        rule: &Rule,
        obs: &Observation,
        host: &str,
        event: &str,
    ) -> anyhow::Result<()> {
        let mut sent = false;
        for channel in &rule.channels {
            let allowed = match event {
                "reminder" => !c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM notification_deliveries
                     WHERE alert_id=?1 AND channel_id=?2 AND state IN ('queued','sending'))",
                    params![self.id, channel.id],
                    |r| r.get::<_, bool>(0),
                )?,
                // Silence can suppress delivery on just one of several channels.
                // Only follow up where an earlier notification got through.
                "recovered" if self.silenced => c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM notification_deliveries
                     WHERE alert_id=?1 AND channel_id=?2 AND event IN ('firing','reminder')
                       AND state IN ('delivered','queued','sending'))",
                    params![self.id, channel.id],
                    |r| r.get::<_, bool>(0),
                )?,
                _ => true,
            };
            if !allowed {
                continue;
            }
            self.enqueue(c, rule, obs, host, event, channel.id)?;
            sent = true;
        }
        if sent {
            c.execute(
                "UPDATE alert_events SET last_notified=?1,reminders=reminders+?2 WHERE id=?3",
                params![obs.time, event == "reminder", self.id],
            )?;
        }
        Ok(())
    }

    fn enqueue(
        &self,
        c: &Connection,
        rule: &Rule,
        obs: &Observation,
        host: &str,
        event: &str,
        channel: i64,
    ) -> anyhow::Result<()> {
        let event_id = uuid::Uuid::new_v4().simple().to_string();
        let payload = json!({
            "source":"armilore","event_id":event_id,"event":event,"host":host,
            "alert_id":self.id,"rule_id":rule.id,"name":rule.name,"metric":rule.metric,"target":obs.target,
            "operator":rule.operator,"threshold":rule.threshold,"value":obs.value,
            "unit":rules::unit(&rule.metric),"extreme":self.extreme,"raised_at":self.raised,
            "time":obs.time,"acknowledged":self.ack,
            "resumed":self.resume_pending && event=="firing"
        });
        anyhow::ensure!(
            c.execute(
                "INSERT INTO notification_deliveries(alert_id,alert_key,channel_id,channel_name,
               event_id,event,payload,updated_at)
            SELECT ?1,?2,id,name,?3,?4,?5,?6 FROM notification_channels WHERE id=?7",
                params![
                    self.id,
                    format!("{}:{}", rule.id, obs.target),
                    event_id,
                    event,
                    payload.to_string(),
                    obs.time,
                    channel
                ]
            )? == 1,
            "missing alert channel"
        );
        Ok(())
    }
}
