//! One time zone and the union of up to eight five-field Cron rules.
//! Existing single-rule expressions have the same on-disk representation.
use super::cron::{Cron, first_occurrence};
use jiff::{Timestamp, tz::TimeZone};
use serde::Serialize;
use std::fmt;

pub(crate) struct Calendar {
    zone: TimeZone,
    rules: Vec<Cron>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "rule", rename_all = "snake_case")]
pub(crate) enum Invalid {
    Zone,
    Count,
    Rule(usize),
}

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Zone => f.write_str("unknown schedule time zone"),
            Self::Count => f.write_str("choose 1–8 schedule rules"),
            Self::Rule(i) => write!(f, "invalid or unreachable five-field Cron rule #{i}"),
        }
    }
}

impl std::error::Error for Invalid {}

impl Calendar {
    pub(crate) fn parse(expression: &str, timezone: &str) -> Result<Self, Invalid> {
        if expression.len() > 8 * 128 + 7 {
            return Err(Invalid::Count);
        }
        let zone = crate::host::timezone::resolve(timezone).ok_or(Invalid::Zone)?;
        let mut rules = Vec::new();
        for (i, rule) in expression.split(';').enumerate() {
            if i >= 8 {
                return Err(Invalid::Count);
            }
            rules.push(Cron::parse(rule.trim()).map_err(|_| Invalid::Rule(i + 1))?);
        }
        Ok(Self { zone, rules })
    }

    pub(super) fn matches(&self, minute: Timestamp) -> bool {
        let local = self.zone.to_datetime(minute);
        self.rules.iter().any(|rule| rule.matches(local))
            && first_occurrence(&self.zone, local) == Some(minute)
    }

    /// Merge individual streams in timestamp order. A minute shared by several
    /// rules is reserved once. An invalid rule cannot hide behind a valid one.
    pub(crate) fn upcoming(&self, now: i64, count: usize) -> Result<Vec<i64>, Invalid> {
        let mut cursors = self
            .rules
            .iter()
            .enumerate()
            .map(|(i, rule)| rule.next(&self.zone, now).ok_or(Invalid::Rule(i + 1)))
            .collect::<Result<Vec<_>, _>>()?;
        let mut times = Vec::with_capacity(count);
        for slot in 0..count {
            let next = *cursors.iter().min().ok_or(Invalid::Count)?;
            times.push(next);
            if slot + 1 == count {
                break;
            }
            for (i, cursor) in cursors.iter_mut().enumerate() {
                if *cursor == next {
                    *cursor = self.rules[i]
                        .next(&self.zone, next)
                        .ok_or(Invalid::Rule(i + 1))?;
                }
            }
        }
        Ok(times)
    }

    // Use the scheduler's time-zone data here. Browser tzdata may be older.
    pub(crate) fn local_label(&self, seconds: i64) -> Option<String> {
        let stamp = Timestamp::from_second(seconds).ok()?;
        Some(
            self.zone
                .to_datetime(stamp)
                .strftime("%Y-%m-%d %H:%M")
                .to_string(),
        )
    }
}
