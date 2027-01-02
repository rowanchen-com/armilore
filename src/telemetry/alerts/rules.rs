//! Metric identities and comparisons shared by the HTTP editor and the sampler.
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct ChannelRef {
    pub id: i64,
    pub revision: i64,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Rule {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub revision: i64,
    #[serde(default)]
    pub silence_revision: i64,
    pub name: String,
    pub metric: String,
    pub target: String,
    pub operator: String,
    pub threshold: f64,
    pub enabled: bool,
    pub hits: i64,
    pub clear_hits: i64,
    pub repeat_minutes: i64,
    pub repeat_limit: i64,
    pub channels: Vec<ChannelRef>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Source {
    Host,
    Applications,
    Databases,
    Websites,
    Containers,
    Services,
}
impl Source {
    pub(super) fn of(metric: &str) -> Self {
        match metric {
            "app" => Self::Applications,
            "container" => Self::Containers,
            "service" | "project" | "cert_expire" | "website_expire" => Self::Services,
            "database" => Self::Databases,
            "website_5xx" | "website_error" => Self::Websites,
            _ => Self::Host,
        }
    }
    pub(super) fn interval(self) -> u64 {
        match self {
            Self::Host => 5,
            Self::Databases | Self::Websites => 60,
            Self::Containers => 15,
            Self::Applications | Self::Services => 30,
        }
    }
}

pub(crate) fn unit(metric: &str) -> Option<&'static str> {
    match metric {
        "cpu" | "memory" | "swap" | "disk" | "disk_inode" | "website_error" => Some("%"),
        "website_5xx" | "panel_login" | "login_failure" | "password_change" | "backup_failure" => {
            Some("count")
        }
        "load1" | "load5" | "load15" => Some(""),
        "service" | "container" | "app" | "project" | "database" => Some("up"),
        "cert_expire" | "website_expire" => Some("days"),
        "net_in" | "net_out" | "disk_read" | "disk_write" => Some("MiB/s"),
        _ => None,
    }
}

impl Rule {
    pub(super) fn source(&self) -> Source {
        Source::of(&self.metric)
    }

    pub(crate) fn valid(&self) -> bool {
        let Some(unit) = unit(&self.metric) else {
            return false;
        };
        let target = matches!(
            self.metric.as_str(),
            "disk" | "disk_inode" | "net_in" | "net_out" | "disk_read" | "disk_write"
        );
        let valid_target = match self.metric.as_str() {
            "service" => {
                crate::host::systemd::valid_unit(&self.target)
                    && self.target.ends_with(".service")
                    && self.target.len() > 8
            }
            "container" => self.target.is_empty() || crate::docker::valid_name(&self.target),
            "app" | "cert_expire" | "website_expire" | "website_5xx" | "website_error" => true,
            "project" => {
                self.target.is_empty()
                    || crate::host::daemons::valid_daemon_name(&self.target)
                        .is_ok_and(|s| s == self.target)
            }
            "database" => {
                self.target.len() <= 128
                    && self.target.trim() == self.target
                    && !self.target.contains(['/', '\\'])
            }
            _ => target || self.target.is_empty(),
        };
        let valid_threshold = match unit {
            "up" => self.operator == "lt" && self.threshold == 1.0,
            "days" => {
                self.operator == "lte"
                    && (0.0..=3650.0).contains(&self.threshold)
                    && self.threshold.fract() == 0.0
            }
            "count" => (0.0..=1e9).contains(&self.threshold) && self.threshold.fract() == 0.0,
            "%" => (0.0..=100.0).contains(&self.threshold),
            _ => (0.0..=1e9).contains(&self.threshold),
        };
        self.id >= 0
            && self.revision >= 0
            && self.silence_revision >= 0
            && (self.id != 0 || self.silence_revision == 0)
            && (self.id == 0) == (self.revision == 0)
            && self.name.chars().count() <= 80
            && self.name.trim() == self.name
            && !self.name.chars().any(char::is_control)
            && valid_target
            && self.target.len() <= 4096
            && !self.target.chars().any(char::is_control)
            && matches!(self.operator.as_str(), "gt" | "gte" | "lt" | "lte")
            && valid_threshold
            && (1..=720).contains(&self.hits)
            && (1..=720).contains(&self.clear_hits)
            && (0..=1440).contains(&self.repeat_minutes)
            && (1..=100).contains(&self.repeat_limit)
            && self
                .channels
                .iter()
                .all(|channel| channel.id > 0 && channel.revision > 0)
            && self
                .channels
                .windows(2)
                .all(|pair| pair[0].id != pair[1].id)
            && (!self.channels.is_empty() || self.repeat_minutes == 0)
    }

    pub(crate) fn subscribe(&self, c: &Connection, id: i64) -> rusqlite::Result<()> {
        c.execute("DELETE FROM alert_subscriptions WHERE rule_id=?1", [id])?;
        let mut insert =
            c.prepare_cached("INSERT INTO alert_subscriptions(rule_id,channel_id) VALUES(?1,?2)")?;
        for channel in &self.channels {
            insert.execute(params![id, channel.id])?;
        }
        Ok(())
    }

    pub(super) fn matches(&self, value: f64) -> bool {
        match self.operator.as_str() {
            "gt" => value > self.threshold,
            "gte" => value >= self.threshold,
            "lt" => value < self.threshold,
            "lte" => value <= self.threshold,
            _ => false,
        }
    }
}

pub(crate) fn list(c: &Connection, enabled_only: bool) -> rusqlite::Result<Vec<Rule>> {
    let mut subscriptions = BTreeMap::<i64, Vec<ChannelRef>>::new();
    let mut links = c.prepare_cached(
        "SELECT s.rule_id,c.id,c.revision FROM alert_subscriptions s
         JOIN notification_channels c ON c.id=s.channel_id ORDER BY s.rule_id,s.channel_id",
    )?;
    let mut rows = links.query([])?;
    while let Some(r) = rows.next()? {
        subscriptions
            .entry(r.get(0)?)
            .or_default()
            .push(ChannelRef {
                id: r.get(1)?,
                revision: r.get(2)?,
            });
    }
    let mut query = c.prepare_cached(
        "SELECT a.id,a.revision,a.name,a.metric,a.target,a.operator,a.threshold,a.enabled,
                a.hits,a.clear_hits,a.repeat_minutes,a.repeat_limit,a.silence_revision
           FROM alert_rules a
          WHERE ?1=0 OR a.enabled=1 ORDER BY a.id",
    )?;
    let rows = query.query_map([enabled_only], |r| {
        let id = r.get(0)?;
        Ok(Rule {
            id,
            revision: r.get(1)?,
            name: r.get(2)?,
            metric: r.get(3)?,
            target: r.get(4)?,
            operator: r.get(5)?,
            threshold: r.get(6)?,
            enabled: r.get(7)?,
            hits: r.get(8)?,
            clear_hits: r.get(9)?,
            repeat_minutes: r.get(10)?,
            repeat_limit: r.get(11)?,
            channels: subscriptions.remove(&id).unwrap_or_default(),
            silence_revision: r.get(12)?,
        })
    })?;
    rows.collect()
}
