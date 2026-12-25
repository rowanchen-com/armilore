//! Host telemetry: a background sampler that refreshes the host snapshot every 5 seconds,
//! keeps 24 hours of metric samples in memory, and raises or resolves threshold alerts.

use crate::db::Database;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, RwLock};
use sysinfo::{Disks, Networks, System};

const MAX_SAMPLES: usize = 17_280; // 24h at 5s interval

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricSample {
    pub time: i64,
    pub cpu: f32,
    pub memory: f32,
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
    pub used_percent: f32,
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
    pub percent: f32,
}

#[derive(Debug, Clone, Serialize)]
pub struct CpuDetail {
    pub model_name: String,
    pub cores: usize,
    pub per_core: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessSnapshot {
    pub pid: u32,
    pub name: String,
    pub cpu: f32,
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

#[derive(Clone)]
pub struct TelemetryService {
    samples: Arc<RwLock<VecDeque<MetricSample>>>,
    latest: Arc<RwLock<Snapshot>>,
}

impl TelemetryService {
    pub fn new(db: Database) -> Self {
        let mut sys = System::new_all();
        sys.refresh_all();
        let mut disks = Disks::new_with_refreshed_list();
        let mut networks = Networks::new_with_refreshed_list();

        let initial_snap = build_snapshot(&sys, &disks, &networks);
        let initial_sample = MetricSample {
            time: Utc::now().timestamp(),
            cpu: sys.global_cpu_usage(),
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
        };

        let samples_ref = svc.samples.clone();
        let latest_ref = svc.latest.clone();

        tokio::spawn(async move {
            let mut prev_rx = total_net_rx(&networks);
            let mut prev_tx = total_net_tx(&networks);
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
            loop {
                interval.tick().await;
                sys.refresh_cpu_usage();
                sys.refresh_memory();
                sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
                disks.refresh(true);
                networks.refresh(true);

                let cur_rx = total_net_rx(&networks);
                let cur_tx = total_net_tx(&networks);
                let download = cur_rx.saturating_sub(prev_rx) as f64 / 5.0;
                let upload = cur_tx.saturating_sub(prev_tx) as f64 / 5.0;
                prev_rx = cur_rx;
                prev_tx = cur_tx;

                let snap = build_snapshot(&sys, &disks, &networks);
                let sample = MetricSample {
                    time: Utc::now().timestamp(),
                    cpu: (sys.global_cpu_usage() * 10.0).round() / 10.0,
                    memory: (snap.memory.used_percent * 10.0).round() / 10.0,
                    load: snap.load.load1,
                    download,
                    upload,
                    read: 0.0,
                    write: 0.0,
                };

                let disk_pct = snap.disks.first().map(|d| d.percent).unwrap_or(0.0);
                evaluate_alerts(
                    &db,
                    sample.cpu as f64,
                    sample.memory as f64,
                    disk_pct as f64,
                );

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

fn total_net_rx(networks: &Networks) -> u64 {
    networks.values().map(|n| n.total_received()).sum()
}

fn total_net_tx(networks: &Networks) -> u64 {
    networks.values().map(|n| n.total_transmitted()).sum()
}

fn build_snapshot(sys: &System, disks: &Disks, networks: &Networks) -> Snapshot {
    let mem_total = sys.total_memory();
    let mem_used = sys.used_memory();
    let mem_avail = sys.available_memory();
    let mem_pct = if mem_total > 0 {
        (mem_used as f64 / mem_total as f64 * 100.0) as f32
    } else {
        0.0
    };

    let load = System::load_average();
    let cpus = sys.cpus();
    let model_name = cpus
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "CPU".to_string());
    let per_core = cpus
        .iter()
        .map(|c| (c.cpu_usage() * 10.0).round() / 10.0)
        .collect();

    let disk_items: Vec<DiskItem> = disks
        .iter()
        .filter(|d| d.total_space() > 0)
        .map(|d| {
            let size = d.total_space();
            let free = d.available_space();
            let used = size.saturating_sub(free);
            let percent = (used as f64 / size as f64 * 100.0) as f32;
            DiskItem {
                path: d.mount_point().to_string_lossy().to_string(),
                device: d.name().to_string_lossy().to_string(),
                fs_type: d.file_system().to_string_lossy().to_string(),
                size,
                used,
                free,
                percent: (percent * 10.0).round() / 10.0,
            }
        })
        .collect();

    let mut ips = Vec::new();
    let net_items: Vec<NetworkInfo> = networks
        .iter()
        .map(|(name, data)| {
            let addrs: Vec<String> = data
                .ip_networks()
                .iter()
                .map(|ip| ip.addr.to_string())
                .collect();
            for a in &addrs {
                if !a.starts_with("127.")
                    && !a.starts_with("::1")
                    && !a.starts_with("fe80:")
                    && !ips.contains(a)
                {
                    ips.push(a.clone());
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

    let mut procs: Vec<ProcessSnapshot> = sys
        .processes()
        .iter()
        .map(|(pid, p)| ProcessSnapshot {
            pid: pid.as_u32(),
            name: p.name().to_string_lossy().to_string(),
            cpu: p.cpu_usage(),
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
            cores: cpus.len().max(1),
            per_core,
        },
        memory: MemoryInfo {
            total: mem_total,
            used: mem_used,
            available: mem_avail,
            cached: 0,
            used_percent: (mem_pct * 10.0).round() / 10.0,
        },
        swap: SwapInfo {
            total: sys.total_swap(),
            used: sys.used_swap(),
        },
        load: LoadInfo {
            load1: (load.one * 100.0).round() / 100.0,
            load5: (load.five * 100.0).round() / 100.0,
            load15: (load.fifteen * 100.0).round() / 100.0,
        },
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
