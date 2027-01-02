//! Persistence controls never suspend live metrics or alarm evaluation.
use super::{Database, MetricSample, MinuteAccumulator, TelemetryService, io::Rates};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

const KEY: &str = "monitor.recording";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Policy {
    enabled: bool,
    seconds: i64,
    days: i64,
    network: String,
    disk: String,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: true,
            seconds: 5,
            days: 30,
            network: String::new(),
            disk: String::new(),
        }
    }
}
impl Policy {
    fn validate(&self) -> Result<()> {
        ensure!(
            matches!(self.seconds, 5 | 10 | 15 | 30 | 60) && (1..=30).contains(&self.days),
            "invalid monitoring interval or retention"
        );
        for name in [&self.disk, &self.network] {
            ensure!(
                name.len() <= 255 && !name.chars().any(char::is_control),
                "invalid device name"
            );
        }
        Ok(())
    }
}
pub(super) struct Recorder {
    policy: Policy,
    bucket: MinuteAccumulator,
    slot: Option<i64>,
}

impl Recorder {
    pub(super) fn load(db: &Database, time: i64) -> Result<Self> {
        let policy: Policy = db
            .get_setting(KEY)?
            .map(|s| serde_json::from_str(&s))
            .transpose()?
            .unwrap_or_default();
        policy.validate()?;
        Ok(Self {
            policy,
            bucket: MinuteAccumulator::new(time),
            slot: None,
        })
    }
    fn reset(&mut self) {
        self.slot = None;
        self.bucket = MinuteAccumulator::new(jiff::Timestamp::now().as_second());
    }
    pub(super) fn tick(
        &mut self,
        db: &Database,
        sample: &MetricSample,
        rates: &Rates,
        prune: bool,
    ) {
        let current = sample.time.div_euclid(self.policy.seconds);
        if self.policy.enabled && self.slot != Some(current) {
            self.slot = Some(current);
            self.bucket.record(db, sample, rates);
        }
        if prune {
            super::prune_old_metrics(db, sample.time, self.policy.days);
        }
    }
}

impl TelemetryService {
    pub(crate) fn policy(&self) -> Policy {
        self.recorder
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .policy
            .clone()
    }
    pub(crate) fn update_policy(&self, policy: Policy, previous: Policy) -> Result<()> {
        policy.validate()?;
        let mut writer = self.recorder.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(
            writer.policy == previous,
            "monitor settings changed, refresh before saving"
        );
        self.db.set_setting(KEY, &serde_json::to_string(&policy)?)?;
        if policy.enabled != previous.enabled || policy.seconds != previous.seconds {
            writer.reset()
        }
        writer.policy = policy;
        Ok(())
    }
    pub(crate) fn clear_metrics(&self) -> Result<()> {
        let mut writer = self.recorder.lock().unwrap_or_else(|e| e.into_inner());
        self.db.with_conn(|db| {
            let tx = db.unchecked_transaction()?;
            tx.execute("DELETE FROM device_samples", [])?;
            tx.execute("DELETE FROM metric_samples", [])?;
            tx.execute("DELETE FROM metric_devices", [])?;
            tx.commit()?;
            Ok(())
        })?;
        writer.reset();
        self.live
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .samples
            .clear();
        Ok(())
    }
}
