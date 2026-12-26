//! Host telemetry: a background sampler that refreshes the host snapshot every 5 seconds,
//! keeps 24 hours of metric samples in memory, and raises or resolves threshold alerts.

use crate::db::Database;
use jiff::Timestamp;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use sysinfo::{Disks, Networks, ProcessRefreshKind, ProcessesToUpdate, System};

const MAX_SAMPLES: usize = 17_280; // 24h at 5s interval
const SAMPLE_INTERVAL_SECS: f64 = 5.0;
const METRIC_RETENTION_SECS: i64 = 30 * 86_400; // 30 days persistent SQLite retention
const METRIC_PRUNE_INTERVAL_SECS: i64 = 6 * 3600;

#[inline]
fn round2(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    (v * 100.0).round() / 100.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricSample {
    pub time: i64,
    pub cpu: f64,
    pub memory: f64,
    pub load: f64,
    pub download: f64,
    pub upload: f64,
    pub read: f64,
    pub write: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostInfo {
    pub hostname: String,
    pub platform: String,
    pub platform_version: String,
    pub kernel_version: String,
    pub kernel_arch: String,
    pub uptime: u64,
    pub procs: usize,
    pub ips: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemoryInfo {
    pub total: u64,
    pub used: u64,
    pub available: u64,
    pub cached: u64,
    pub used_percent: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SwapInfo {
    pub total: u64,
    pub used: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoadInfo {
    pub load1: f64,
    pub load5: f64,
    pub load15: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskItem {
    pub path: String,
    pub device: String,
    pub fs_type: String,
    pub size: u64,
    pub used: u64,
    pub free: u64,
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CpuDetail {
    pub model_name: String,
    pub cores: usize,
    pub per_core: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessSnapshot {
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
    pub rss: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkInfo {
    pub name: String,
    pub mac: String,
    pub received: u64,
    pub sent: u64,
    pub addresses: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub host: HostInfo,
    pub cpu: CpuDetail,
    pub memory: MemoryInfo,
    pub swap: SwapInfo,
    pub load: LoadInfo,
    pub disks: Vec<DiskItem>,
    pub networks: Vec<NetworkInfo>,
    pub top_cpu: Vec<ProcessSnapshot>,
    pub top_memory: Vec<ProcessSnapshot>,
}

/// Uses the native load average when available, falling back to an EWMA of busy cores.
struct LoadTracker {
    load1: f64,
    load5: f64,
    load15: f64,
    initialized: bool,
}

impl LoadTracker {
    fn new() -> Self {
        Self {
            load1: 0.0,
            load5: 0.0,
            load15: 0.0,
            initialized: false,
        }
    }

    fn update(&mut self, cpu_pct: f64, cores: usize) -> LoadInfo {
        if let Ok(native) = System::load_average() {
            return LoadInfo {
                load1: round2(native.one),
                load5: round2(native.five),
                load15: round2(native.fifteen),
            };
        }

        // Instantaneous equivalent runnable load: active cores = (cpu% / 100) * logical_cores
        let instant = (cpu_pct.clamp(0.0, 100.0) / 100.0) * (cores.max(1) as f64);
        if !self.initialized {
            self.load1 = instant;
            self.load5 = instant;
            self.load15 = instant;
            self.initialized = true;
        } else {
            let a1 = 1.0 - (-SAMPLE_INTERVAL_SECS / 60.0).exp();
            let a5 = 1.0 - (-SAMPLE_INTERVAL_SECS / 300.0).exp();
            let a15 = 1.0 - (-SAMPLE_INTERVAL_SECS / 900.0).exp();
            self.load1 += a1 * (instant - self.load1);
            self.load5 += a5 * (instant - self.load5);
            self.load15 += a15 * (instant - self.load15);
        }
        LoadInfo {
            load1: round2(self.load1),
            load5: round2(self.load5),
            load15: round2(self.load15),
        }
    }
}

#[derive(Clone)]
pub struct TelemetryService {
    db: Database,
    samples: Arc<RwLock<VecDeque<MetricSample>>>,
    latest: Arc<RwLock<Snapshot>>,
    containers: Arc<AtomicUsize>,
}

struct MinuteAccumulator {
    bucket_start: i64,
    count: usize,
    cpu: f64,
    memory: f64,
    load: f64,
    download: f64,
    upload: f64,
    read: f64,
    write: f64,
}

impl MinuteAccumulator {
    fn new(now: i64) -> Self {
        Self {
            bucket_start: now - (now % 60),
            count: 0,
            cpu: 0.0,
            memory: 0.0,
            load: 0.0,
            download: 0.0,
            upload: 0.0,
            read: 0.0,
            write: 0.0,
        }
    }

    /// Accumulates a 5-second sample and flushes the completed 1-minute average when
    /// crossing a minute boundary. Discard an unfinished future bucket after a clock correction.
    fn push(&mut self, sample: &MetricSample) -> Option<MetricSample> {
        let bucket = sample.time - (sample.time % 60);
        if bucket < self.bucket_start {
            *self = Self::new(sample.time);
        }
        let flushed = if self.count > 0 && bucket > self.bucket_start {
            Some(self.finish())
        } else {
            None
        };
        if flushed.is_some() || self.count == 0 {
            self.bucket_start = bucket;
            self.count = 0;
            self.cpu = 0.0;
            self.memory = 0.0;
            self.load = 0.0;
            self.download = 0.0;
            self.upload = 0.0;
            self.read = 0.0;
            self.write = 0.0;
        }
        self.count += 1;
        self.cpu += sample.cpu;
        self.memory += sample.memory;
        self.load += sample.load;
        self.download += sample.download;
        self.upload += sample.upload;
        self.read += sample.read;
        self.write += sample.write;
        flushed
    }

    fn finish(&self) -> MetricSample {
        let n = self.count.max(1) as f64;
        MetricSample {
            time: self.bucket_start,
            cpu: round2(self.cpu / n),
            memory: round2(self.memory / n),
            load: round2(self.load / n),
            download: round2(self.download / n),
            upload: round2(self.upload / n),
            read: round2(self.read / n),
            write: round2(self.write / n),
        }
    }
}

fn persist_metric_sample(db: &Database, sample: &MetricSample) {
    let _ = db.with_conn(|c| {
        c.execute(
            "INSERT OR REPLACE INTO metric_samples
             (ts, cpu, memory, load, download, upload, disk_read, disk_write)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                sample.time,
                sample.cpu,
                sample.memory,
                sample.load,
                sample.download,
                sample.upload,
                sample.read,
                sample.write,
            ],
        )?;
        Ok(())
    });
}

fn prune_old_metrics(db: &Database, now: i64) {
    let cutoff = now - METRIC_RETENTION_SECS;
    let _ = db.with_conn(|c| {
        c.execute("DELETE FROM metric_samples WHERE ts < ?1", params![cutoff])?;
        Ok(())
    });
}

fn query_persisted_samples(db: &Database, cutoff: i64, bucket_secs: i64) -> Vec<MetricSample> {
    let bucket = bucket_secs.max(60);
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT (ts / ?2) * ?2 AS bucket_ts,
                    AVG(cpu), AVG(memory), AVG(load),
                    AVG(download), AVG(upload), AVG(disk_read), AVG(disk_write)
             FROM metric_samples
             WHERE ts >= ?1 AND ts <= unixepoch()
             GROUP BY bucket_ts
             ORDER BY bucket_ts ASC",
        )?;
        let rows = stmt.query_map(params![cutoff, bucket], |r| {
            Ok(MetricSample {
                time: r.get(0)?,
                cpu: round2(r.get(1)?),
                memory: round2(r.get(2)?),
                load: round2(r.get(3)?),
                download: round2(r.get(4)?),
                upload: round2(r.get(5)?),
                read: round2(r.get(6)?),
                write: round2(r.get(7)?),
            })
        })?;
        Ok(rows.flatten().collect())
    })
    .unwrap_or_default()
}

impl TelemetryService {
    pub fn new(db: Database) -> anyhow::Result<Self> {
        let mut sys = System::new_all()?;
        std::thread::sleep(std::time::Duration::from_millis(250));
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let proc_kind = ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_disk_usage();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_kind);
        let mut disks = Disks::new_with_refreshed_list()?;
        let mut networks = Networks::new_with_refreshed_list()?;
        let mut load_tracker = LoadTracker::new();

        let initial_cpu = round2(sys.global_cpu_usage() as f64);
        let initial_cores = sys.cpus().len().max(1);
        let initial_load = load_tracker.update(initial_cpu, initial_cores);
        let initial_snap = build_snapshot(&sys, &disks, &networks, initial_load);
        let now_ts = Timestamp::now().as_second();
        let initial_sample = MetricSample {
            time: now_ts,
            cpu: initial_cpu,
            memory: initial_snap.memory.used_percent,
            load: initial_snap.load.load1,
            download: 0.0,
            upload: 0.0,
            read: 0.0,
            write: 0.0,
        };

        // Pre-seed recent persisted points so charts survive panel restarts/upgrades.
        let seeded = query_persisted_samples(&db, now_ts - 3600, 60);
        let mut deque = VecDeque::with_capacity(seeded.len() + 512);
        for item in seeded {
            deque.push_back(item);
        }
        deque.push_back(initial_sample);

        let svc = Self {
            db: db.clone(),
            samples: Arc::new(RwLock::new(deque)),
            latest: Arc::new(RwLock::new(initial_snap)),
            containers: Arc::new(AtomicUsize::new(0)),
        };

        let samples_ref = svc.samples.clone();
        let latest_ref = svc.latest.clone();
        let containers_ref = svc.containers.clone();

        // Background Docker container count probe (every 15s, non-blocking)
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));
            loop {
                interval.tick().await;
                let count = probe_docker_container_count().await;
                containers_ref.store(count, Ordering::Relaxed);
            }
        });

        tokio::spawn(async move {
            let mut prev_rx = total_net_rx(&networks);
            let mut prev_tx = total_net_tx(&networks);
            let mut prev_linux_disk = read_linux_diskstats();
            let mut minute_acc = MinuteAccumulator::new(Timestamp::now().as_second());
            let mut last_pruned = Timestamp::now().as_second();

            let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut previous = std::time::Instant::now();
            interval.tick().await; // consume immediate 0ms tick so first sample is a real 5s window
            loop {
                interval.tick().await;
                sys.refresh_cpu_usage();
                sys.refresh_memory();
                sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_kind);
                disks.refresh(true);
                networks.refresh(true);

                let instant = std::time::Instant::now();
                let elapsed = instant.duration_since(previous).as_secs_f64().max(0.001);
                previous = instant;
                let cur_rx = total_net_rx(&networks);
                let cur_tx = total_net_tx(&networks);
                let download = round2(cur_rx.saturating_sub(prev_rx) as f64 / elapsed);
                let upload = round2(cur_tx.saturating_sub(prev_tx) as f64 / elapsed);
                prev_rx = cur_rx;
                prev_tx = cur_tx;

                let (disk_read_bps, disk_write_bps) =
                    if let (Some(prev), Some(curr)) = (prev_linux_disk, read_linux_diskstats()) {
                        prev_linux_disk = Some(curr);
                        (
                            round2(curr.0.saturating_sub(prev.0) as f64 / elapsed),
                            round2(curr.1.saturating_sub(prev.1) as f64 / elapsed),
                        )
                    } else {
                        let (r_bytes, w_bytes) = total_process_disk_delta(&sys);
                        (
                            round2(r_bytes as f64 / elapsed),
                            round2(w_bytes as f64 / elapsed),
                        )
                    };

                let cpu_pct = round2(sys.global_cpu_usage() as f64);
                let cores = sys.cpus().len().max(1);
                let load_info = load_tracker.update(cpu_pct, cores);
                let snap = build_snapshot(&sys, &disks, &networks, load_info);
                let ts = Timestamp::now().as_second();

                let sample = MetricSample {
                    time: ts,
                    cpu: cpu_pct,
                    memory: round2(snap.memory.used_percent),
                    load: round2(snap.load.load1),
                    download,
                    upload,
                    read: disk_read_bps,
                    write: disk_write_bps,
                };

                if let Some(avg_min) = minute_acc.push(&sample) {
                    persist_metric_sample(&db, &avg_min);
                    if ts < last_pruned || ts - last_pruned >= METRIC_PRUNE_INTERVAL_SECS {
                        prune_old_metrics(&db, ts);
                        last_pruned = ts;
                    }
                }

                let disk_pct = snap.disks.first().map(|d| d.percent).unwrap_or(0.0);
                evaluate_alerts(&db, sample.cpu, sample.memory, disk_pct);

                if let Ok(mut guard) = latest_ref.write() {
                    *guard = snap;
                }
                if let Ok(mut guard) = samples_ref.write() {
                    while guard.back().is_some_and(|s| s.time >= sample.time) {
                        guard.pop_back();
                    }
                    if guard.len() >= MAX_SAMPLES {
                        guard.pop_front();
                    }
                    guard.push_back(sample);
                }
            }
        });

        Ok(svc)
    }

    pub fn container_count(&self) -> usize {
        self.containers.load(Ordering::Relaxed)
    }

    pub fn snapshot(&self) -> Snapshot {
        self.latest
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| Snapshot {
                host: HostInfo {
                    hostname: "localhost".into(),
                    platform: std::env::consts::OS.into(),
                    platform_version: String::new(),
                    kernel_version: String::new(),
                    kernel_arch: std::env::consts::ARCH.into(),
                    uptime: 0,
                    procs: 0,
                    ips: vec![],
                },
                cpu: CpuDetail {
                    model_name: "CPU".into(),
                    cores: 1,
                    per_core: vec![],
                },
                memory: MemoryInfo {
                    total: 0,
                    used: 0,
                    available: 0,
                    cached: 0,
                    used_percent: 0.0,
                },
                swap: SwapInfo { total: 0, used: 0 },
                load: LoadInfo {
                    load1: 0.0,
                    load5: 0.0,
                    load15: 0.0,
                },
                disks: vec![],
                networks: vec![],
                top_cpu: vec![],
                top_memory: vec![],
            })
    }

    pub fn samples_for_range(&self, range: &str) -> Vec<MetricSample> {
        let now = Timestamp::now().as_second();
        // Long ranges use indexed SQL bucket aggregation (<= 240 points) for millisecond loads
        // and persistence across panel restarts; short ranges use crisp 5s in-memory samples.
        let persisted_cfg = match range {
            "6h" => Some((21_600i64, 120i64)),
            "24h" => Some((86_400i64, 360i64)),
            "7d" => Some((7 * 86_400i64, 2_520i64)),
            "30d" => Some((30 * 86_400i64, 10_800i64)),
            _ => None,
        };
        if let Some((secs, bucket)) = persisted_cfg {
            let mut rows = query_persisted_samples(&self.db, now - secs, bucket);
            if let Ok(guard) = self.samples.read()
                && let Some(latest) = guard.back()
                && rows.last().is_none_or(|r| latest.time > r.time)
            {
                rows.push(latest.clone());
            }
            if rows.len() >= 2 {
                if rows.len() > 240 {
                    rows.drain(..rows.len() - 240);
                }
                return rows;
            }
        }
        let secs: i64 = match range {
            "1h" => 3600,
            "6h" => 21_600,
            "24h" => 86_400,
            "7d" => 7 * 86_400,
            "30d" => 30 * 86_400,
            _ => 900,
        };
        let cutoff = now - secs;
        let all: Vec<MetricSample> = self
            .samples
            .read()
            .map(|g| g.iter().filter(|s| s.time >= cutoff).cloned().collect())
            .unwrap_or_default();
        if all.len() <= 240 {
            return all;
        }
        // Include the newest sample even if the interval does not divide evenly.
        (0..240)
            .map(|i| all[i * (all.len() - 1) / 239].clone())
            .collect()
    }
}

async fn probe_docker_container_count() -> usize {
    let mut cmd = tokio::process::Command::new("docker");
    cmd.args(["ps", "-aq"]).kill_on_drop(true);
    match tokio::time::timeout(std::time::Duration::from_secs(2), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .count(),
        _ => 0,
    }
}

/// Sums `(read_bytes_delta, written_bytes_delta)` reported by all processes since the previous
/// `sysinfo` refresh. Used on Windows and as a fallback when `/proc/diskstats` is unavailable.
fn total_process_disk_delta(sys: &System) -> (u64, u64) {
    let mut read_total = 0u64;
    let mut write_total = 0u64;
    for process in sys.processes().values() {
        let io = process.disk_usage();
        read_total = read_total.saturating_add(io.read_bytes);
        write_total = write_total.saturating_add(io.written_bytes);
    }
    (read_total, write_total)
}

/// Reads cumulative `(read_bytes, write_bytes)` across whole block devices from Linux
/// `/proc/diskstats` (512 bytes per sector). Returns `None` on non-Linux hosts.
#[cfg(target_os = "linux")]
fn read_linux_diskstats() -> Option<(u64, u64)> {
    let text = std::fs::read_to_string("/proc/diskstats").ok()?;
    let mut read_sectors = 0u64;
    let mut write_sectors = 0u64;
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 {
            continue;
        }
        let name = cols[2];
        if name.starts_with("loop")
            || name.starts_with("ram")
            || name.starts_with("dm-")
            || name.starts_with("sr")
        {
            continue;
        }
        // Keep whole disks (sda, vda, xvda, nvme0n1, mmcblk0) and skip partitions (sda1, nvme0n1p1)
        let is_whole = if name.starts_with("nvme") || name.starts_with("mmcblk") {
            !name.contains('p')
        } else {
            !name.chars().next_back().is_some_and(|c| c.is_ascii_digit())
        };
        if !is_whole {
            continue;
        }
        if let (Ok(r), Ok(w)) = (cols[5].parse::<u64>(), cols[9].parse::<u64>()) {
            read_sectors = read_sectors.saturating_add(r);
            write_sectors = write_sectors.saturating_add(w);
        }
    }
    Some((
        read_sectors.saturating_mul(512),
        write_sectors.saturating_mul(512),
    ))
}

#[cfg(not(target_os = "linux"))]
fn read_linux_diskstats() -> Option<(u64, u64)> {
    None
}

/// Assigns a stable display priority so real physical LAN IPv4 always beats virtual/Docker/WSL
/// adapters and IPv6 (IPv6 is only selected when no IPv4 exists at all).
fn ip_priority(iface_name: &str, addr: std::net::IpAddr) -> Option<u8> {
    let lower = iface_name.to_ascii_lowercase();
    let is_virtual = lower.contains("vethernet")
        || lower.contains("wsl")
        || lower.contains("docker")
        || lower.contains("hyper-v")
        || lower.contains("vmware")
        || lower.contains("virtualbox")
        || lower.contains("vbox")
        || lower.contains("clash")
        || lower.contains("mihomo")
        || lower.contains("tun")
        || lower.contains("tap")
        || lower.contains("wg")
        || lower.starts_with("br-")
        || lower.starts_with("veth")
        || lower.starts_with("virbr");

    match addr {
        std::net::IpAddr::V4(v4) => {
            if v4.is_loopback() || v4.is_unspecified() || v4.is_link_local() || v4.is_broadcast() {
                return None;
            }
            let [a, b, _, _] = v4.octets();
            if a == 198 && (b == 18 || b == 19) {
                Some(3) // Proxy TUN fake-IP range
            } else if is_virtual {
                Some(2) // Virtual / Docker / WSL IPv4
            } else if a == 192 && b == 168 || a == 10 {
                Some(0) // Primary physical LAN IPv4
            } else {
                Some(1) // 172.16-31/12 LAN or public routable IPv4
            }
        }
        std::net::IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xffc0) == 0xfe80 {
                return None;
            }
            Some(if is_virtual { 5 } else { 4 })
        }
    }
}

fn total_net_rx(networks: &Networks) -> u64 {
    networks.values().map(|n| n.total_received()).sum()
}

fn total_net_tx(networks: &Networks) -> u64 {
    networks.values().map(|n| n.total_transmitted()).sum()
}

fn build_snapshot(sys: &System, disks: &Disks, networks: &Networks, load: LoadInfo) -> Snapshot {
    let mem_total = sys.total_memory();
    let mem_used = sys.used_memory();
    let mem_avail = sys.available_memory();
    let mem_pct = if mem_total > 0 {
        round2(mem_used as f64 / mem_total as f64 * 100.0)
    } else {
        0.0
    };

    let cpus = sys.cpus();
    let core_count = cpus.len().max(1);
    let model_name = cpus
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "CPU".to_string());
    let per_core = cpus.iter().map(|c| round2(f64::from(c.usage()))).collect();

    let disk_items: Vec<DiskItem> = disks
        .iter()
        .filter(|d| d.total_space() > 0)
        .map(|d| {
            let size = d.total_space();
            let free = d.available_space();
            let used = size.saturating_sub(free);
            let percent = round2(used as f64 / size as f64 * 100.0);
            DiskItem {
                path: d.mount_point().to_string_lossy().to_string(),
                device: d.name().to_string_lossy().to_string(),
                fs_type: d.file_system().to_string_lossy().to_string(),
                size,
                used,
                free,
                percent,
            }
        })
        .collect();

    let mut ranked_ips: Vec<(u8, String)> = Vec::new();
    let net_items: Vec<NetworkInfo> = networks
        .iter()
        .map(|(name, data)| {
            let name = name.to_string_lossy();
            let addrs: Vec<String> = data
                .ip_networks()
                .iter()
                .map(|ip| ip.addr.to_string())
                .collect();
            for net in data.ip_networks() {
                if let Some(tier) = ip_priority(&name, net.addr) {
                    let s = net.addr.to_string();
                    if !ranked_ips.iter().any(|(_, existing)| existing == &s) {
                        ranked_ips.push((tier, s));
                    }
                }
            }
            NetworkInfo {
                name: name.into_owned(),
                mac: data.mac_address().to_string(),
                received: data.total_received(),
                sent: data.total_transmitted(),
                addresses: addrs,
            }
        })
        .collect();
    ranked_ips.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let ips: Vec<String> = ranked_ips.into_iter().map(|(_, ip)| ip).collect();

    // Normalize process CPU usage to 0–100% of total host capacity
    let core_divisor = core_count as f64;
    let mut procs: Vec<ProcessSnapshot> = sys
        .processes()
        .iter()
        .map(|(pid, p)| ProcessSnapshot {
            pid: pid.as_u32(),
            name: p.name().to_string_lossy().to_string(),
            cpu: round2((p.cpu_usage() as f64 / core_divisor).clamp(0.0, 100.0)),
            rss: p.memory(),
        })
        .collect();

    procs.sort_by(|a, b| {
        b.cpu
            .partial_cmp(&a.cpu)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let top_cpu = procs.iter().take(6).cloned().collect();

    procs.sort_by_key(|p| std::cmp::Reverse(p.rss));
    let top_memory = procs.iter().take(6).cloned().collect();

    Snapshot {
        host: HostInfo {
            hostname: System::host_name().unwrap_or_else(|_| "localhost".into()),
            platform: System::name().unwrap_or_else(|_| std::env::consts::OS.into()),
            platform_version: System::os_version().unwrap_or_default(),
            kernel_version: System::kernel_version().unwrap_or_default(),
            kernel_arch: std::env::consts::ARCH.to_string(),
            uptime: System::uptime().unwrap_or_default(),
            procs: sys.processes().len(),
            ips,
        },
        cpu: CpuDetail {
            model_name,
            cores: core_count,
            per_core,
        },
        memory: MemoryInfo {
            total: mem_total,
            used: mem_used,
            available: mem_avail,
            cached: 0,
            used_percent: mem_pct,
        },
        swap: SwapInfo {
            total: sys.total_swap(),
            used: sys.used_swap(),
        },
        load,
        disks: disk_items,
        networks: net_items,
        top_cpu,
        top_memory,
    }
}

fn evaluate_alerts(db: &Database, cpu: f64, mem: f64, disk: f64) {
    let values = [("cpu", cpu), ("memory", mem), ("disk", disk)];
    let now = Timestamp::now().as_second();
    let _ = db.with_conn(|c| {
        for (metric, val) in values {
            let mut stmt = c.prepare("SELECT threshold, enabled FROM alert_rules WHERE metric = ?1")?;
            let Ok((threshold, enabled)): Result<(f64, i64), _> =
                stmt.query_row(params![metric], |r| Ok((r.get(0)?, r.get(1)?)))
            else {
                continue;
            };
            let active_id: Option<i64> = c
                .prepare("SELECT id FROM alert_events WHERE metric = ?1 AND resolved_at IS NULL ORDER BY id DESC LIMIT 1")?
                .query_row(params![metric], |r| r.get(0))
                .ok();
            if enabled != 0 && val >= threshold {
                if active_id.is_none() {
                    let _ = c.execute(
                        "INSERT INTO alert_events (metric, value, threshold, raised_at) VALUES (?1, ?2, ?3, ?4)",
                        params![metric, val, threshold, now],
                    );
                }
            } else if let Some(id) = active_id {
                let _ = c.execute(
                    "UPDATE alert_events SET resolved_at = ?1 WHERE id = ?2",
                    params![now, id],
                );
            }
        }
        Ok(())
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minute_accumulator_and_persisted_metric_buckets_work() {
        let dir = std::env::temp_dir().join(format!("armilore-metric-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("armilore.db")).unwrap();

        let mut acc = MinuteAccumulator::new(1_700_000_040);
        assert!(
            acc.push(&MetricSample {
                time: 1_700_000_045,
                cpu: 10.0,
                memory: 40.0,
                load: 0.5,
                download: 100.0,
                upload: 50.0,
                read: 10.0,
                write: 20.0,
            })
            .is_none()
        );
        assert!(
            acc.push(&MetricSample {
                time: 1_700_000_050,
                cpu: 30.0,
                memory: 50.0,
                load: 1.5,
                download: 300.0,
                upload: 150.0,
                read: 30.0,
                write: 40.0,
            })
            .is_none()
        );
        let flushed = acc
            .push(&MetricSample {
                time: 1_700_000_105,
                cpu: 80.0,
                memory: 60.0,
                load: 2.0,
                download: 0.0,
                upload: 0.0,
                read: 0.0,
                write: 0.0,
            })
            .unwrap();
        assert_eq!(flushed.cpu, 20.0);
        assert_eq!(flushed.memory, 45.0);
        assert_eq!(flushed.download, 200.0);

        persist_metric_sample(&db, &flushed);
        persist_metric_sample(
            &db,
            &MetricSample {
                time: flushed.time - METRIC_RETENTION_SECS - 120,
                ..flushed.clone()
            },
        );
        prune_old_metrics(&db, flushed.time);
        let rows = query_persisted_samples(&db, 0, 60);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].cpu, 20.0);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
