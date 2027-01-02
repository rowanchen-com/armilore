mod devices;
use super::{MetricSample, io::Rates, round2};
use crate::db::Database;
pub(crate) use devices::Device;
use rusqlite::params;

pub(crate) const METRIC_RETENTION_SECS: i64 = 30 * 86_400; // 30 days persistent SQLite retention

pub(super) struct MinuteAccumulator {
    devices: devices::Totals,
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
    pub(super) fn new(now: i64) -> Self {
        Self {
            devices: Default::default(),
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

    pub(super) fn record(&mut self, db: &Database, sample: &MetricSample, io: &Rates) -> bool {
        let flushed = self.push(sample);
        if let Some(average) = &flushed {
            self.persist_metric_sample(db, average);
        }
        self.devices.observe(io);
        flushed.is_some()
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

    fn persist_metric_sample(&self, db: &Database, sample: &MetricSample) {
        if let Err(error) = db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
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
            self.devices.persist(&tx, sample.time)?;
            tx.commit()?;
            Ok(())
        }) {
            tracing::error!("persist metric minute: {error}");
        }
    }
}

pub(super) fn prune_old_metrics(db: &Database, now: i64, days: i64) {
    // A sample timestamp is the start of its minute. Keep the complete first
    // minute of the rolling window even if this tick ran a few seconds late.
    let cutoff = now.div_euclid(60) * 60 - days * 86400;
    if let Err(error) = db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        tx.execute("DELETE FROM metric_samples WHERE ts < ?1", params![cutoff])?;
        tx.execute(
            "DELETE FROM metric_devices WHERE NOT EXISTS(
           SELECT 1 FROM device_samples WHERE device_id=metric_devices.id)",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }) {
        tracing::error!("prune metric history: {error}");
    }
}

pub(super) fn query_persisted_samples(
    db: &Database,
    cutoff: i64,
    bucket_secs: i64,
) -> Vec<MetricSample> {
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

#[derive(serde::Serialize)]
struct ArchiveBucket {
    count: i64,
    mean: MetricSample,
    peak: MetricSample,
}

#[derive(serde::Deserialize)]
pub(crate) struct HistoryQuery {
    kind: Option<String>,
    device: Option<String>,
    minutes: Option<i64>,
    start: Option<i64>,
    end: Option<i64>,
}

pub(crate) struct HistoryWindow {
    now: i64,
    start: i64,
    end: i64,
    step: i64,
    device: Option<Device>,
}

impl HistoryQuery {
    // A rolling window always ends on the host's latest completed minute.
    pub(crate) fn window(self) -> anyhow::Result<HistoryWindow> {
        let now = jiff::Timestamp::now().as_second().div_euclid(60) * 60;
        let (start, end) = match (self.minutes, self.start, self.end) {
            (Some(minutes), None, None) if (1..=METRIC_RETENTION_SECS / 60).contains(&minutes) => {
                (now - minutes * 60, now)
            }
            (None, Some(start), Some(end))
                if start >= now - METRIC_RETENTION_SECS
                    && start < end
                    && end <= now
                    && start % 60 == 0
                    && end % 60 == 0 =>
            {
                (start, end)
            }
            _ => anyhow::bail!("select a completed minute range within the last 30 days"),
        };
        // At most 360 buckets aligned to the requested start, including the partial final bucket.
        let step = ((end - start - 1) / (360 * 60) + 1) * 60;
        let device = match (self.kind, self.device) {
            (None, None) => None,
            (Some(kind), Some(name))
                if matches!(kind.as_str(), "disk" | "network")
                    && !name.is_empty()
                    && name.len() <= 255
                    && !name.chars().any(char::is_control) =>
            {
                Some(Device { kind, name })
            }
            _ => anyhow::bail!("invalid metric device"),
        };
        Ok(HistoryWindow {
            now,
            start,
            end,
            step,
            device,
        })
    }
}

impl HistoryWindow {
    pub(crate) fn archive(self, conn: &rusqlite::Connection) -> anyhow::Result<serde_json::Value> {
        let mut report = metric_window(conn, self.start, self.end, self.step, self.device)?;
        report["devices"] = serde_json::to_value(devices::list(conn)?)?;
        report["now"] = self.now.into();
        Ok(report)
    }
}

impl super::TelemetryService {
    pub(crate) fn metric_window(
        &self,
        start: i64,
        end: i64,
        step: i64,
        device: Option<Device>,
    ) -> anyhow::Result<serde_json::Value> {
        self.db
            .with_conn(|conn| metric_window(conn, start, end, step, device))
    }
}

// Keep sample counts so callers can weight averages across restarts and partial buckets.
fn metric_window(
    conn: &rusqlite::Connection,
    start: i64,
    end: i64,
    step: i64,
    device: Option<Device>,
) -> anyhow::Result<serde_json::Value> {
    let samples = if let Some(target) = &device {
        serde_json::Value::Array(devices::archive(conn, target, start, end, step)?)
    } else {
        serde_json::to_value(host_archive(conn, start, end, step)?)?
    };
    Ok(serde_json::json!({"start":start,"end":end,"step":step,"samples":samples,"device":device}))
}

fn host_archive(
    conn: &rusqlite::Connection,
    start: i64,
    end: i64,
    step: i64,
) -> anyhow::Result<Vec<ArchiveBucket>> {
    let mut stmt = conn.prepare(
        "SELECT ?1 + ((ts - ?1) / ?3) * ?3 AS slot, COUNT(*),
            AVG(cpu),AVG(memory),AVG(load),AVG(download),AVG(upload),AVG(disk_read),AVG(disk_write),
            MAX(cpu),MAX(memory),MAX(load),MAX(download),MAX(upload),MAX(disk_read),MAX(disk_write)
         FROM metric_samples WHERE ts >= ?1 AND ts < ?2
         GROUP BY slot ORDER BY slot",
    )?;
    let rows = stmt.query_map(params![start, end, step], |r| {
        let sample = |i: usize| -> rusqlite::Result<MetricSample> {
            Ok(MetricSample {
                time: r.get(0)?,
                cpu: r.get(i)?,
                memory: r.get(i + 1)?,
                load: r.get(i + 2)?,
                download: r.get(i + 3)?,
                upload: r.get(i + 4)?,
                read: r.get(i + 5)?,
                write: r.get(i + 6)?,
            })
        };
        Ok(ArchiveBucket {
            count: r.get(1)?,
            mean: sample(2)?,
            peak: sample(9)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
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

        acc.persist_metric_sample(&db, &flushed);
        acc.persist_metric_sample(
            &db,
            &MetricSample {
                time: flushed.time - METRIC_RETENTION_SECS - 120,
                ..flushed.clone()
            },
        );
        prune_old_metrics(&db, flushed.time, 30);
        let rows = query_persisted_samples(&db, 0, 60);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].cpu, 20.0);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
