//! Keep a separate time series for each actual mount and network interface.
//! Missing readings and reset counters must never be interpreted as zero usage.
use super::super::{MetricSample, Snapshot, round2};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Readings {
    pub(super) sites: BTreeMap<String, i64>,
    pub(super) projects: Option<std::collections::BTreeSet<String>>,
    pub(super) databases: Vec<super::databases::Check>,
    values: BTreeMap<&'static str, BTreeMap<String, f64>>,
}

const MIB: f64 = 1048576.0;

impl Readings {
    // Sample a rolling minute, just like rate alerts. Do not copy usernames,
    // user agents, client addresses or task output into delivery payloads.
    pub(super) fn recent_events(
        &mut self,
        c: &rusqlite::Connection,
        time: i64,
    ) -> anyhow::Result<()> {
        let counts=c.query_row("SELECT
          (SELECT count(*) FROM panel_login_logs WHERE created_at>?1 AND created_at<=?2 AND status='success'),
          (SELECT count(*) FROM panel_login_logs WHERE created_at>?1 AND created_at<=?2 AND status<>'success'),
          (SELECT count(*) FROM operation_logs WHERE created_at>?1 AND created_at<=?2 AND resource='auth' AND action='password' AND status='success'),
          (SELECT count(*) FROM tasks WHERE finished_at>?1 AND finished_at<=?2 AND status IN ('failed','partial','interrupted')
              AND action IN ('backup','object_backup','backup.create','database.backup','website.backup','volume.backup','mongo.dump'))",
          [time-60,time],|r|Ok([r.get::<_,i64>(0)?,r.get(1)?,r.get(2)?,r.get(3)?]))?;
        for (metric, n) in [
            "panel_login",
            "login_failure",
            "password_change",
            "backup_failure",
        ]
        .into_iter()
        .zip(counts)
        {
            self.insert(metric, String::new(), n as f64);
        }
        Ok(())
    }
    pub(super) fn retain(&mut self, metric: &str, targets: &std::collections::BTreeSet<String>) {
        if let Some(values) = self.values.get_mut(metric) {
            values.retain(|k, _| targets.contains(k));
        }
    }
    pub(super) fn insert(&mut self, metric: &'static str, target: String, value: f64) {
        self.values.entry(metric).or_default().insert(target, value);
    }

    pub(super) fn status(&mut self, metric: &'static str, target: String, healthy: bool) {
        self.insert(metric, target, if healthy { 1.0 } else { 0.0 });
    }
    pub fn sample(snap: &Snapshot, sample: &MetricSample, inodes: bool) -> Self {
        let mut readings = Self::default();
        let mut add = |metric: &'static str, target: &str, value: f64| {
            if value.is_finite() {
                readings.values.entry(metric).or_default().insert(
                    target.into(),
                    if matches!(metric, "net_in" | "net_out" | "disk_read" | "disk_write") {
                        (value * 1_000_000.0).round() / 1_000_000.0
                    } else {
                        round2(value)
                    },
                );
            }
        };
        if !snap.cpu.per_core.is_empty() {
            add("cpu", "", sample.cpu);
        }
        if snap.memory.total > 0 {
            add("memory", "", sample.memory);
        }
        if snap.swap.total > 0 {
            add(
                "swap",
                "",
                100.0 * snap.swap.used as f64 / snap.swap.total as f64,
            );
        }
        add("load1", "", snap.load.load1);
        add("load5", "", snap.load.load5);
        add("load15", "", snap.load.load15);
        for (target, rate) in &snap.io.disk {
            if let Some(rate) = rate {
                add("disk_read", target, rate.input / MIB);
                add("disk_write", target, rate.output / MIB);
            }
        }
        for disk in &snap.disks {
            add("disk", &disk.path, disk.percent);
            if inodes && let Some((used, total)) = disk.inodes {
                add("disk_inode", &disk.path, 100.0 * used as f64 / total as f64);
            }
        }
        for (target, rate) in &snap.io.network {
            if let Some(rate) = rate {
                add("net_in", target, rate.input / MIB);
                add("net_out", target, rate.output / MIB);
            }
        }
        readings
    }

    pub fn matching<'a>(
        &'a self,
        metric: &str,
        target: &'a str,
    ) -> impl Iterator<Item = (&'a String, &'a f64)> {
        self.values
            .get(metric)
            .into_iter()
            .flatten()
            .filter(move |(key, _)| target.is_empty() || key.as_str() == target)
    }
}
