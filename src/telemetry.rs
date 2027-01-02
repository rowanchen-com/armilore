//! Host telemetry: a background sampler that refreshes the host snapshot every 5 seconds,
//! keeps 24 hours of metric samples in memory, and raises or resolves threshold alerts.

pub(crate) mod alerts;
mod history;
mod recording;
pub(crate) use history::{Device, HistoryQuery, METRIC_RETENTION_SECS};
pub(crate) use recording::Policy;
mod io;
mod sampling;

use crate::db::Database;
use history::{MinuteAccumulator, prune_old_metrics, query_persisted_samples};
use jiff::Timestamp;
use sampling::{build_snapshot, total_process_disk_delta};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, RwLock};
use sysinfo::{Disks, Networks, ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System};

const MAX_SAMPLES: usize = 17_280; // 24h at 5s interval
const SAMPLE_INTERVAL_SECS: f64 = 5.0;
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
    pub ip: String,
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
    pub inodes: Option<(u64, u64)>,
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
    pub started: u64,
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
    pub rss: u64,
    pub can_terminate: bool,
}

pub(crate) fn can_terminate(process: &sysinfo::Process) -> bool {
    let pid = process.pid().as_u32();
    pid > 1 && pid != std::process::id() && process.thread_kind().is_none()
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
    #[serde(skip)]
    pub processes: Vec<ProcessSnapshot>,
    pub host: HostInfo,
    pub cpu: CpuDetail,
    pub memory: MemoryInfo,
    pub swap: SwapInfo,
    pub load: LoadInfo,
    pub disks: Vec<DiskItem>,
    pub networks: Vec<NetworkInfo>,
    pub io: io::Rates,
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

/// Publish a host snapshot and its sample together. Readers never mix two
/// different collection intervals, even during a clock change.
struct LiveData {
    snapshot: Arc<Snapshot>,
    samples: VecDeque<MetricSample>,
}

pub(crate) struct Inventory {
    pub websites: i64,
    pub databases: i64,
    pub schedules: i64,
    pub installed: i64,
    pub open_alerts: i64,
}

#[derive(Clone)]
pub struct TelemetryService {
    db: Database,
    live: Arc<RwLock<LiveData>>,
    recorder: Arc<std::sync::Mutex<recording::Recorder>>,
    containers: Arc<RwLock<Option<Vec<String>>>>,
    pub(crate) alerts: alerts::Tracker,
}

impl TelemetryService {
    pub fn new(db: Database) -> anyhow::Result<Self> {
        // Linux reports each thread's shared RSS again. Sample process leaders only,
        // including the initial baseline used for the first CPU and disk deltas.
        let proc_kind = ProcessRefreshKind::nothing()
            .without_tasks()
            .with_cpu()
            .with_memory()
            .with_disk_usage();
        let mut sys =
            System::new_with_specifics(RefreshKind::everything().with_processes(proc_kind))?;
        std::thread::sleep(std::time::Duration::from_millis(250));
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, proc_kind);
        let mut disks = Disks::new_with_refreshed_list()?;
        let mut networks = Networks::new_with_refreshed_list()?;
        let mut load_tracker = LoadTracker::new();

        let initial_cpu = round2(sys.global_cpu_usage() as f64);
        let initial_cores = sys.cpus().len().max(1);
        let initial_load = load_tracker.update(initial_cpu, initial_cores);
        let mut initial_snap = build_snapshot(&sys, &disks, &networks, initial_load);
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
        deque.extend(seeded.into_iter().filter(|s| s.time < now_ts));
        deque.push_back(initial_sample);

        let mut counters = io::Counters::default();
        initial_snap.io = counters.update(now_ts, &initial_snap.networks, SAMPLE_INTERVAL_SECS);
        alerts::retention::schedule(db.clone());
        let tracker = alerts::Tracker::default();
        let recorder = Arc::new(std::sync::Mutex::new(recording::Recorder::load(
            &db, now_ts,
        )?));
        let svc = Self {
            recorder: recorder.clone(),
            alerts: tracker.clone(),
            db: db.clone(),
            live: Arc::new(RwLock::new(LiveData {
                snapshot: Arc::new(initial_snap),
                samples: deque,
            })),
            containers: Default::default(),
        };

        let live = svc.live.clone();

        tokio::spawn(async move {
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
                let cpu_pct = round2(sys.global_cpu_usage() as f64);
                let cores = sys.cpus().len().max(1);
                let load_info = load_tracker.update(cpu_pct, cores);
                let mut snap = build_snapshot(&sys, &disks, &networks, load_info);
                let ts = Timestamp::now().as_second();

                snap.io = counters.update(ts, &snap.networks, elapsed);
                let (download, upload) = snap.io.network_total();
                let (disk_read_bps, disk_write_bps) = snap.io.disk_total().unwrap_or_else(|| {
                    let (read, write) = total_process_disk_delta(&sys);
                    (
                        round2(read as f64 / elapsed),
                        round2(write as f64 / elapsed),
                    )
                });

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

                let prune = ts < last_pruned || ts - last_pruned >= METRIC_PRUNE_INTERVAL_SECS;
                recorder
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .tick(&db, &sample, &snap.io, prune);
                if prune {
                    alerts::retention::schedule(db.clone());
                    last_pruned = ts;
                }

                tracker.sample(&db, &snap, &sample, elapsed);

                let mut data = live.write().unwrap_or_else(|err| err.into_inner());
                while data.samples.back().is_some_and(|s| s.time >= sample.time) {
                    data.samples.pop_back();
                }
                if data.samples.len() >= MAX_SAMPLES {
                    data.samples.pop_front();
                }
                data.samples.push_back(sample);
                data.snapshot = Arc::new(snap);
            }
        });

        Ok(svc)
    }

    pub fn container_count(&self) -> Option<usize> {
        self.containers.read().ok()?.as_ref().map(Vec::len)
    }

    /// A single consistent inventory for the monitoring and MCP exporters.
    pub(crate) fn inventory(&self) -> anyhow::Result<Inventory> {
        self.db.with_conn(|c| {
            let mut statement = c.prepare_cached(
                "SELECT (SELECT count(*) FROM websites),
                        (SELECT count(*) FROM database_profiles),
                        (SELECT count(*) FROM schedules),
                        (SELECT count(*) FROM app_installs),
                        (SELECT count(*) FROM alert_events WHERE resolved_at IS NULL)",
            )?;
            Ok(statement.query_row([], |row| {
                Ok(Inventory {
                    websites: row.get(0)?,
                    databases: row.get(1)?,
                    schedules: row.get(2)?,
                    installed: row.get(3)?,
                    open_alerts: row.get(4)?,
                })
            })?)
        })
    }

    pub(crate) fn container_names(&self) -> Option<Vec<String>> {
        self.containers.read().ok()?.clone()
    }

    fn live(&self) -> std::sync::RwLockReadGuard<'_, LiveData> {
        self.live.read().unwrap_or_else(|err| err.into_inner())
    }

    pub fn snapshot(&self) -> Arc<Snapshot> {
        self.live().snapshot.clone()
    }

    pub(crate) fn current(&self) -> (Arc<Snapshot>, MetricSample) {
        let live = self.live();
        let sample = live.samples.back().expect("sampler seeded at startup");
        (live.snapshot.clone(), sample.clone())
    }

    /// Only resume from a sample still present in the current minute.
    pub fn samples_after(&self, since: i64) -> Option<(Arc<Snapshot>, Vec<MetricSample>)> {
        let live = self.live();
        let samples = &live.samples;
        let latest = samples.back()?.time;
        if since > latest || since < latest - 60 {
            return None;
        }
        let index = samples.iter().rposition(|s| s.time <= since)?;
        (samples[index].time == since).then(|| {
            (
                live.snapshot.clone(),
                samples.range(index + 1..).cloned().collect(),
            )
        })
    }

    pub fn samples_for_range(&self, range: &str) -> (Arc<Snapshot>, Vec<MetricSample>) {
        let (seconds, bucket) = match range {
            "1h" => (3600, None),
            "6h" => (21_600, Some(120)),
            "24h" => (86_400, Some(360)),
            "7d" => (7 * 86_400, Some(2_520)),
            "30d" => (30 * 86_400, Some(10_800)),
            _ => (900, None),
        };
        let cutoff = Timestamp::now().as_second() - seconds;
        // Never hold the live lock during an archive query.
        let archive = bucket.map(|step| query_persisted_samples(&self.db, cutoff, step));
        let live = self.live();
        let samples = &live.samples;
        if let Some(mut rows) = archive
            && let Some(latest) = samples.back()
        {
            rows.retain(|s| s.time < latest.time);
            if !rows.is_empty() {
                rows.push(latest.clone());
                return (live.snapshot.clone(), rows);
            }
        }
        // The deque is ordered. Copy only the returned points, even on a
        // fallback from a long range after a restart.
        let start = samples.partition_point(|s| s.time < cutoff);
        let len = samples.len() - start;
        let history = if len <= 240 {
            samples.range(start..).cloned().collect()
        } else {
            (0..240)
                .map(|i| samples[start + i * (len - 1) / 239].clone())
                .collect()
        };
        (live.snapshot.clone(), history)
    }
}
