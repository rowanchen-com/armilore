//! Host telemetry: a background sampler that refreshes the host snapshot every 5 seconds,
//! keeps 24 hours of metric samples in memory, and raises or resolves threshold alerts.

use crate::db::Database;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use sysinfo::{Disks, Networks, ProcessRefreshKind, ProcessesToUpdate, System};

const MAX_SAMPLES: usize = 17_280; // 24h at 5s interval
const SAMPLE_INTERVAL_SECS: f64 = 5.0;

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

/// Maintains real POSIX load average on Unix and EWMA CPU-equivalent load average on Windows
/// (where `System::load_average()` always returns zeros).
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
        let native = System::load_average();
        if cfg!(not(target_os = "windows"))
            || native.one > 0.0
            || native.five > 0.0
            || native.fifteen > 0.0
        {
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
    samples: Arc<RwLock<VecDeque<MetricSample>>>,
    latest: Arc<RwLock<Snapshot>>,
    containers: Arc<AtomicUsize>,
}

impl TelemetryService {
    pub fn new(db: Database) -> Self {
        let mut sys = System::new_all();
        std::thread::sleep(std::time::Duration::from_millis(250));
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let proc_kind = ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_disk_usage();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_kind);
        let mut disks = Disks::new_with_refreshed_list();
        let mut networks = Networks::new_with_refreshed_list();
        let mut load_tracker = LoadTracker::new();

        let initial_cpu = round2(sys.global_cpu_usage() as f64);
        let initial_cores = sys.cpus().len().max(1);
        let initial_load = load_tracker.update(initial_cpu, initial_cores);
        let initial_snap = build_snapshot(&sys, &disks, &networks, initial_load);
        let initial_sample = MetricSample {
            time: Utc::now().timestamp(),
            cpu: initial_cpu,
            memory: initial_snap.memory.used_percent,
            load: initial_snap.load.load1,
            download: 0.0,
            upload: 0.0,
            read: 0.0,
            write: 0.0,
        };

        let mut deque = VecDeque::with_capacity(512);
        deque.push_back(initial_sample);

        let svc = Self {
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

            let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
            interval.tick().await; // consume immediate 0ms tick so first sample is a real 5s window
            loop {
                interval.tick().await;
                sys.refresh_cpu_usage();
                sys.refresh_memory();
                sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_kind);
                disks.refresh(true);
                networks.refresh(true);

                let cur_rx = total_net_rx(&networks);
                let cur_tx = total_net_tx(&networks);
                let download = round2(cur_rx.saturating_sub(prev_rx) as f64 / SAMPLE_INTERVAL_SECS);
                let upload = round2(cur_tx.saturating_sub(prev_tx) as f64 / SAMPLE_INTERVAL_SECS);
                prev_rx = cur_rx;
                prev_tx = cur_tx;

                let (disk_read_bps, disk_write_bps) =
                    if let (Some(prev), Some(curr)) = (prev_linux_disk, read_linux_diskstats()) {
                        prev_linux_disk = Some(curr);
                        (
                            round2(curr.0.saturating_sub(prev.0) as f64 / SAMPLE_INTERVAL_SECS),
                            round2(curr.1.saturating_sub(prev.1) as f64 / SAMPLE_INTERVAL_SECS),
                        )
                    } else {
                        let (r_bytes, w_bytes) = total_process_disk_delta(&sys);
                        (
                            round2(r_bytes as f64 / SAMPLE_INTERVAL_SECS),
                            round2(w_bytes as f64 / SAMPLE_INTERVAL_SECS),
                        )
                    };

                let cpu_pct = round2(sys.global_cpu_usage() as f64);
                let cores = sys.cpus().len().max(1);
                let load_info = load_tracker.update(cpu_pct, cores);
                let snap = build_snapshot(&sys, &disks, &networks, load_info);

                let sample = MetricSample {
                    time: Utc::now().timestamp(),
                    cpu: cpu_pct,
                    memory: round2(snap.memory.used_percent),
                    load: round2(snap.load.load1),
                    download,
                    upload,
                    read: disk_read_bps,
                    write: disk_write_bps,
                };

                let disk_pct = snap.disks.first().map(|d| d.percent).unwrap_or(0.0);
                evaluate_alerts(&db, sample.cpu, sample.memory, disk_pct);

                if let Ok(mut guard) = latest_ref.write() {
                    *guard = snap;
                }
                if let Ok(mut guard) = samples_ref.write() {
                    if guard.len() >= MAX_SAMPLES {
                        guard.pop_front();
                    }
                    guard.push_back(sample);
                }
            }
        });

        svc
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
        let secs: i64 = match range {
            "1h" => 3600,
            "6h" => 21_600,
            "24h" => 86_400,
            _ => 900,
        };
        let cutoff = Utc::now().timestamp() - secs;
        let all: Vec<MetricSample> = self
            .samples
            .read()
            .map(|g| g.iter().filter(|s| s.time >= cutoff).cloned().collect())
            .unwrap_or_default();
        if all.len() <= 240 {
            return all;
        }
        let step = (all.len() / 240).max(1);
        all.into_iter().step_by(step).collect()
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

fn build_snapshot(
    sys: &System,
    disks: &Disks,
    networks: &Networks,
    load: LoadInfo,
) -> Snapshot {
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
    let per_core = cpus
        .iter()
        .map(|c| round2(c.cpu_usage() as f64))
        .collect();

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
            let addrs: Vec<String> = data
                .ip_networks()
                .iter()
                .map(|ip| ip.addr.to_string())
                .collect();
            for net in data.ip_networks() {
                if let Some(tier) = ip_priority(name, net.addr) {
                    let s = net.addr.to_string();
                    if !ranked_ips.iter().any(|(_, existing)| existing == &s) {
                        ranked_ips.push((tier, s));
                    }
                }
            }
            NetworkInfo {
                name: name.clone(),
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
            hostname: System::host_name().unwrap_or_else(|| "localhost".into()),
            platform: System::name().unwrap_or_else(|| std::env::consts::OS.into()),
            platform_version: System::os_version().unwrap_or_default(),
            kernel_version: System::kernel_version().unwrap_or_default(),
            kernel_arch: std::env::consts::ARCH.to_string(),
            uptime: System::uptime(),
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
    let now = Utc::now().timestamp();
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
