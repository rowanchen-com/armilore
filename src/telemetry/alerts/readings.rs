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
            if inodes && let Some(value) = inode_percent(&disk.path) {
                add("disk_inode", &disk.path, value);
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

fn inode_percent(path: &str) -> Option<f64> {
    let path = std::ffi::CString::new(path).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: the NUL-terminated path lives through statvfs, which fills the
    // output structure on success. Never access the structure on failure.
    let stat = unsafe {
        if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
            return None;
        }
        stats.assume_init()
    };
    (stat.f_files > 0)
        .then(|| 100.0 * stat.f_files.saturating_sub(stat.f_ffree) as f64 / stat.f_files as f64)
}
