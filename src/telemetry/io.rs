//! Convert monotonic counters into bytes/s separately for each device.
//! A newly discovered or reset device needs two readings before it contributes.
use super::{NetworkInfo, round2};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Rate {
    pub input: f64,
    pub output: f64,
}

#[derive(Default, Clone, Debug, Serialize)]
pub struct Rates {
    pub time: i64,
    pub network: BTreeMap<String, Option<Rate>>,
    pub disk: BTreeMap<String, Option<Rate>>,
}

struct Counter {
    identity: String,
    input: u64,
    output: u64,
}

type Devices = BTreeMap<String, Counter>;

#[derive(Default)]
pub(super) struct Counters {
    network: Devices,
    disk: Devices,
}

fn delta(now: &Counter, before: &Counter, elapsed: f64) -> Option<Rate> {
    if now.identity != before.identity {
        return None;
    }
    Some(Rate {
        input: round2(now.input.checked_sub(before.input)? as f64 / elapsed),
        output: round2(now.output.checked_sub(before.output)? as f64 / elapsed),
    })
}

fn rates(now: &Devices, prior: &Devices, elapsed: f64) -> BTreeMap<String, Option<Rate>> {
    now.iter()
        .map(|(name, counter)| {
            let rate = prior.get(name).and_then(|old| delta(counter, old, elapsed));
            (name.clone(), rate)
        })
        .collect()
}

impl Counters {
    pub(super) fn update(&mut self, time: i64, networks: &[NetworkInfo], elapsed: f64) -> Rates {
        let network = networks
            .iter()
            .map(|n| {
                (
                    n.name.clone(),
                    Counter {
                        identity: n.mac.clone(),
                        input: n.received,
                        output: n.sent,
                    },
                )
            })
            .collect();
        let disk = disk_counters();
        let result = Rates {
            time,
            network: rates(&network, &self.network, elapsed),
            disk: rates(&disk, &self.disk, elapsed),
        };
        self.network = network;
        self.disk = disk;
        result
    }
}

fn sum<'a>(rates: impl Iterator<Item = &'a Rate>) -> (f64, f64) {
    rates.fold((0., 0.), |(a, b), v| (a + v.input, b + v.output))
}

impl Rates {
    pub(super) fn network_total(&self) -> (f64, f64) {
        sum(self.network.values().flatten())
    }

    pub(super) fn disk_total(&self) -> Option<(f64, f64)> {
        if self.disk.is_empty() {
            return None;
        }
        // Do not count both a mapped/RAID volume and its backing disks.
        let physical = |name: &str| !name.starts_with("dm-") && !name.starts_with("md");
        let use_physical = self.disk.keys().any(|name| physical(name));
        Some(sum(self
            .disk
            .iter()
            .filter(|(name, _)| !use_physical || physical(name))
            .filter_map(|(_, v)| v.as_ref())))
    }
}

fn disk_counters() -> Devices {
    use std::path::Path;
    let mut disks = Devices::new();
    let Ok(text) = crate::ops::reader::text("/proc/diskstats") else {
        return disks;
    };
    let root = Path::new("/sys/block");
    let sysfs = root.is_dir();
    for line in text.lines() {
        let mut cols = line.split_whitespace();
        let (Some(major), Some(minor), Some(name)) = (cols.next(), cols.next(), cols.next()) else {
            continue;
        };
        if ["loop", "ram", "sr", "zram"]
            .into_iter()
            .any(|prefix| name.starts_with(prefix))
        {
            continue;
        }
        let device = root.join(name);
        // sysfs lists whole devices, including names ending in digits and virtual volumes.
        let whole = if sysfs {
            device.is_dir()
        } else if name.starts_with("nvme")
            || name.starts_with("mmcblk")
            || name.starts_with("md")
            || name.starts_with("dm-")
        {
            !name.contains('p')
        } else {
            !name
                .chars()
                .next_back()
                .is_some_and(|ch| ch.is_ascii_digit())
        };
        if !whole {
            continue;
        }
        // Fields 6 and 10 count 512-byte sectors regardless of logical block size.
        let (Some(read), Some(write)) = (cols.nth(2), cols.nth(3)) else {
            continue;
        };
        let (Ok(read), Ok(write)) = (read.parse::<u64>(), write.parse::<u64>()) else {
            continue;
        };
        let sequence = crate::ops::reader::text(device.join("diskseq")).unwrap_or_default();
        disks.insert(
            name.to_owned(),
            Counter {
                identity: format!("{major}:{minor}:{}", sequence.trim()),
                input: read.saturating_mul(512),
                output: write.saturating_mul(512),
            },
        );
    }
    disks
}
