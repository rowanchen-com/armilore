//! One reviewed container per dispatch. The controller owns cancellation and
//! the receipt ledger. The selected node owns cutover and recovery tickets.
use super::Action;
use crate::docker::{images::check::Fingerprint, replacement::Receipt};
use crate::{
    config::Layout,
    db::Database,
    docker::{hex_id, image, replacement, valid_name},
    tasks::{self, Cancelled, Control},
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fmt::Write,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::docker) struct Update {
    name: String,
    revision: String,
    image: String,
    candidate: Option<String>,
    fingerprint: Option<Fingerprint>,
}

// Only the first successful member resolves the mutable image reference.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::docker) struct Member {
    pub(in crate::docker) id: Option<String>,
    pub(in crate::docker) candidate: Option<String>,
    pub(in crate::docker) fingerprint: Option<Fingerprint>,
}

fn image_id(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(hex_id)
}

impl Member {
    pub(in crate::docker) fn valid(&self, request: &Action) -> bool {
        match request.action.as_str() {
            "container.replace" => {
                self.candidate.is_none()
                    && self.fingerprint.as_ref().is_none_or(|proof| {
                        proof.valid() && (request.pull_always || self.id.is_some())
                    })
                    && self
                        .id
                        .as_deref()
                        .is_none_or(|v| !request.pull_always && image_id(v))
            }
            "container.finish" | "container.rollback" => {
                self.id.is_none()
                    && self.fingerprint.is_none()
                    && !request.pull_always
                    && image(&request.value)
                    && self
                        .candidate
                        .as_deref()
                        .is_some_and(|id| hex_id(id) && id != request.target)
            }
            _ => false,
        }
    }
}

fn single_line(message: &str) -> String {
    message
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(1024)
        .collect()
}

impl Action {
    fn remaining(
        &self,
        report: &mut String,
        ids: &[String],
        blocked: &HashMap<&str, &str>,
        queued: bool,
    ) -> Result<()> {
        let state = if queued { "queued" } else { "pending" };
        for id in ids {
            if let Some(cause) = blocked.get(self.updates[id].image.as_str()) {
                writeln!(report, "[skipped] {id} {cause}")?;
            } else {
                writeln!(report, "[{state}] {id}")?;
            }
        }
        Ok(())
    }

    pub(super) fn validate_updates(&self, op: &str) -> Result<()> {
        let switching = op == "container.replace";
        ensure!(
            switching || !self.pull_always,
            "unexpected pull during recovery"
        );
        ensure!(
            self.updates.len() == self.targets.len(),
            "missing container reviews"
        );
        let mut names = HashSet::new();
        let mut reviews = HashMap::new();
        let mut ids: HashSet<&str> = self.targets.iter().map(String::as_str).collect();
        for target in &self.targets {
            let item = self
                .updates
                .get(target)
                .context("unknown replacement target")?;
            let reviewed = if switching {
                let fingerprint = item.fingerprint.as_ref();
                let consistent = reviews
                    .insert(item.image.as_str(), fingerprint)
                    .is_none_or(|previous| previous == fingerprint);
                item.candidate.is_none()
                    && hex_id(&item.revision)
                    && consistent
                    && fingerprint.is_none_or(|proof| self.pull_always && proof.valid())
            } else {
                item.fingerprint.is_none()
                    && replacement::valid_ticket(&item.revision)
                    && item
                        .candidate
                        .as_deref()
                        .is_some_and(|id| hex_id(id) && ids.insert(id))
            };
            ensure!(
                reviewed
                    && valid_name(&item.name)
                    && names.insert(&item.name)
                    && image(&item.image),
                "invalid or duplicate replacement target"
            );
        }
        Ok(())
    }

    pub(crate) async fn execute_updates(
        &self,
        db: &Database,
        task: i64,
        layout: &Layout,
    ) -> Result<String> {
        self.run_updates(db, task, |params| async move {
            let member: Action = serde_json::from_value(params)?;
            member.validate_member()?;
            replacement::execute(layout, &member, &|_| {}).await
        })
        .await
    }

    pub(crate) async fn run_updates<F, Fut>(
        &self,
        db: &Database,
        task: i64,
        mut perform: F,
    ) -> Result<String>
    where
        F: FnMut(Value) -> Fut,
        Fut: std::future::Future<Output = Result<String>>,
    {
        ensure!(
            super::replacement_batch(&self.action),
            "invalid replacement action"
        );
        let operation = self.validate_batch()?;
        let mut control = Control::register(task)?;
        let mut pins = HashMap::<&str, String>::new();
        let mut blocked = HashMap::<&str, &str>::new();
        let mut log = String::new();
        for id in &self.targets {
            let item = &self.updates[id];
            writeln!(log, "[plan] {id} {} {}", item.name, item.image)?;
        }
        for (index, id) in self.targets.iter().enumerate() {
            let rest = &self.targets[index + 1..];
            // Once the last member is dispatched there is nothing left to cancel.
            let stop = if rest.is_empty() {
                control.close().is_some()
            } else {
                tasks::flags(task).1
            };
            if stop {
                self.remaining(&mut log, &self.targets[index..], &blocked, false)?;
                return Err(anyhow::Error::new(Cancelled).context(log));
            }
            let item = &self.updates[id];
            let reference = item.image.as_str();
            let progress = (index + 1) * 100 / self.targets.len();
            if let Some(cause) = blocked.get(reference) {
                writeln!(log, "[skipped] {id} {cause}")?;
                writeln!(log, "[progress] {progress}")?;
                continue;
            }
            // If the panel exits during the RPC, the saved report identifies the
            // one uncertain item and all targets that were never dispatched.
            let mut checkpoint = format!("{log}[working] {id}\n");
            self.remaining(&mut checkpoint, rest, &blocked, true)?;
            // The compact task list only reads the tail of the persisted output.
            writeln!(
                checkpoint,
                "[progress] {}",
                index * 100 / self.targets.len()
            )?;
            if let Err(err) = super::publish_batch(db, task, &checkpoint) {
                self.remaining(&mut log, &self.targets[index..], &blocked, false)?;
                return Err(err.context(log));
            }
            let expected = pins.get(reference);
            let mut member = json!({"id":expected,"candidate":item.candidate});
            if let Some(proof) = &item.fingerprint {
                member["fingerprint"] = json!(proof);
            }
            let request = json!({
                "action":operation, "target":id, "confirm":item.name,
                "revision":item.revision, "value":reference,
                "pull_always": self.pull_always && expected.is_none(),
                "batch_member":member,
            });
            let receipt = perform(request)
                .await
                .and_then(|data| Receipt::decode(&data, operation, expected.map(String::as_str)));
            match receipt {
                Ok(Receipt::Deployed { image_id, changed }) => {
                    let state = if changed { "changed" } else { "current" };
                    writeln!(log, "[{state}] {id} {image_id}")?;
                    writeln!(log, "[ok] {id}")?;
                    pins.insert(reference, image_id);
                }
                Ok(Receipt::Finished) => writeln!(log, "[finished] {id}\n[ok] {id}")?,
                Ok(Receipt::Restored) => writeln!(log, "[restored] {id}\n[ok] {id}")?,
                Ok(Receipt::Rejected { error }) => {
                    // Do not roll a bad image through the rest of its group.
                    blocked.insert(reference, id.as_str());
                    writeln!(log, "[failed] {id} {}", single_line(&error))?;
                }
                Err(err) => {
                    self.remaining(&mut log, rest, &blocked, false)?;
                    writeln!(
                        log,
                        "[unverified] {id}: {}",
                        single_line(&format!("{err:#}"))
                    )?;
                    anyhow::bail!("{log}");
                }
            }
            writeln!(log, "[progress] {progress}")?;
        }
        Ok(log)
    }
}
