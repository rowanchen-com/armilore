use anyhow::{Result, ensure};
use jiff::{
    Timestamp,
    civil::{Date, DateTime},
    tz::TimeZone,
};

/// A parsed 5-field cron expression, one bit mask per field. As in Vixie cron, a day
/// matches either the day of month or the day of week when both fields are restricted.
pub(super) struct Cron {
    fields: Vec<u64>,
    intersect_days: bool,
}

/// A missing wall minute has no slot. A repeated minute has only its first
/// occurrence, even if the panel restarts during the second occurrence.
pub(super) fn first_occurrence(zone: &TimeZone, local: DateTime) -> Option<Timestamp> {
    let candidate = zone.to_ambiguous_timestamp(local).earlier().ok()?;
    (zone.to_datetime(candidate) == local).then_some(candidate)
}

fn number(s: &str) -> Result<u32> {
    ensure!(
        !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()),
        "expected a number"
    );
    Ok(s.parse()?)
}

/// Yield only the selected field values, in increasing order.
fn selected(mask: u64, from: i8) -> impl Iterator<Item = i8> {
    let mut remaining = mask & (u64::MAX << from);
    std::iter::from_fn(move || {
        if remaining == 0 {
            return None;
        }
        let n = remaining.trailing_zeros() as i8;
        remaining &= remaining - 1;
        Some(n)
    })
}
impl Cron {
    pub(super) fn parse(expr: &str) -> Result<Self> {
        ensure!(expr.len() <= 128, "expression too long");
        let fields: Vec<_> = expr.split_whitespace().collect();
        ensure!(fields.len() == 5, "expected five cron fields");
        let mut masks = Vec::new();
        for (idx, (lo, hi)) in [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)]
            .into_iter()
            .enumerate()
        {
            let mut mask = 0u64;
            for token in fields[idx].split(',') {
                let (base, step) = match token.split_once('/') {
                    Some((range, n)) => (range, number(n)?),
                    None => (token, 1),
                };
                ensure!((1..=hi - lo + 1).contains(&step), "invalid cron step");
                let (a, b) = if base == "*" {
                    (lo, hi)
                } else if let Some((x, y)) = base.split_once('-') {
                    (number(x)?, number(y)?)
                } else {
                    let n = number(base)?;
                    (n, if token.contains('/') { hi } else { n })
                };
                ensure!(a >= lo && b <= hi && a <= b, "cron field out of range");
                for n in (a..=b).step_by(step as usize) {
                    mask |= 1u64 << if idx == 4 && n == 7 { 0 } else { n };
                }
            }
            masks.push(mask);
        }
        Ok(Self {
            fields: masks,
            // Wildcard steps such as */2 are still wildcard fields.
            intersect_days: fields[2].starts_with('*') || fields[4].starts_with('*'),
        })
    }
    fn matches_day(&self, date: Date) -> bool {
        let day = self.fields[2] & (1u64 << date.day()) != 0;
        let week = self.fields[4] & (1u64 << date.weekday().to_sunday_zero_offset()) != 0;
        if self.intersect_days {
            day && week
        } else {
            day || week
        }
    }

    pub(super) fn matches(&self, dt: DateTime) -> bool {
        self.fields[0] & (1u64 << dt.minute()) != 0
            && self.fields[1] & (1u64 << dt.hour()) != 0
            && self.fields[3] & (1u64 << dt.month()) != 0
            && self.matches_day(dt.date())
    }

    pub(super) fn next(&self, zone: &TimeZone, now: i64) -> Option<i64> {
        let start = now.div_euclid(60).checked_add(1)?.checked_mul(60)?;
        let at = zone.to_datetime(Timestamp::from_second(start).ok()?);
        // Leap days intersected with a weekday step can be decades apart.
        // The whole Gregorian calendar, weekdays included, repeats every 400 years.
        for year in at.year()..=at.year() + 400 {
            let from = if year == at.year() { at.month() } else { 1 };
            for month in selected(self.fields[3], from) {
                let days = Date::new(year, month, 1).ok()?.days_in_month();
                let current = year == at.year() && month == at.month();
                let mut candidates = (1u64 << (days + 1)) - 1;
                if self.intersect_days {
                    candidates &= self.fields[2];
                }
                for day in selected(candidates, if current { at.day() } else { 1 }) {
                    let date = Date::new(year, month, day).ok()?;
                    if !self.matches_day(date) {
                        continue;
                    }
                    let today = date == at.date();
                    for h in selected(self.fields[1], if today { at.hour() } else { 0 }) {
                        let first = if today && h == at.hour() {
                            at.minute()
                        } else {
                            0
                        };
                        for minute in selected(self.fields[0], first) {
                            let local = date.at(h, minute, 0, 0);
                            if let Some(time) = first_occurrence(zone, local)
                                && time.as_second() >= start
                            {
                                return Some(time.as_second());
                            }
                        }
                    }
                }
            }
        }
        None
    }
}
