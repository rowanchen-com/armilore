//! Stop only after Docker has accepted the replacement and its persistent mounts.
//! Recovery uses full IDs; a container occupying the same name is never removed.
use super::{
    Engine, config,
    journal::{Phase, Ticket},
};
use crate::config::Layout;
use crate::docker::engine::healthy;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use tokio::time::{Duration, Instant, sleep};

fn restart_off() -> Value {
    json!({"Name":"no","MaximumRetryCount":0})
}

fn check_owner(ticket: &Ticket, item: &Value) -> Result<()> {
    ensure!(
        item["Id"] != ticket.original && item["Config"]["Labels"][config::OWNER] == ticket.revision,
        "the staging container does not belong to this replacement"
    );
    let name = config::name(item)?;
    ensure!(
        name == ticket.name || name == ticket.stage(),
        "the replacement was renamed outside this operation"
    );
    Ok(())
}

fn stopped(item: &Value) -> bool {
    item["State"]["Running"] == false
        && matches!(item["State"]["Status"].as_str(), Some("created" | "exited"))
}

fn restart_disabled(policy: &Value) -> bool {
    matches!(policy["Name"].as_str(), Some("no" | ""))
}

// Docker reports health durations in nanoseconds. Give slow-starting services
// their configured grace period and retries, within the remote operation budget.
fn health_window(config: &Value) -> Duration {
    let seconds = |key: &str, default: u64| {
        config[key]
            .as_u64()
            .filter(|&n| n != 0)
            .map_or(default, |ns| ns.div_ceil(1_000_000_000))
    };
    let retries = config["Retries"].as_u64().filter(|&n| n != 0).unwrap_or(3);
    let cycle = seconds("Interval", 30) + seconds("Timeout", 30);
    let total = seconds("StartPeriod", 0).saturating_add(cycle.saturating_mul(retries));
    Duration::from_secs(total.clamp(120, 360))
}

async fn wait_healthy(engine: &Engine, id: &str, name: &str) -> Result<Value> {
    let started = Instant::now();
    let mut started_at = None;
    loop {
        let item = engine.inspect(id).await?;
        let stamp = item["State"]["StartedAt"]
            .as_str()
            .context("container start timestamp unavailable")?;
        ensure!(
            config::name(&item)? == name
                && item["State"]["Running"] == true
                && item["State"]["Status"] == "running"
                && started_at.get_or_insert_with(|| stamp.to_owned()).as_str() == stamp,
            "container stopped or restarted during startup"
        );
        let status = &item["State"]["Health"]["Status"];
        if status == "unhealthy" {
            bail!("container failed its health check");
        }
        if healthy(&item) && (status == "healthy" || started.elapsed() >= Duration::from_secs(5)) {
            return Ok(item);
        }
        let limit = health_window(&item["Config"]["Healthcheck"]);
        ensure!(
            started.elapsed() < limit,
            "container did not become healthy in {} seconds",
            limit.as_secs()
        );
        sleep(Duration::from_secs(1)).await;
    }
}

impl Ticket {
    fn check_staging(&self, item: &Value) -> Result<()> {
        check_owner(self, item)?;
        ensure!(
            config::name(item)? == self.stage()
                && item["State"]["Status"] == "created"
                && item["State"]["Running"] == false
                && restart_disabled(&item["HostConfig"]["RestartPolicy"]),
            "the staging container changed before cutover"
        );
        Ok(())
    }

    fn check_replacement(&self, item: &Value) -> Result<()> {
        check_owner(self, item)?;
        let policy = &item["HostConfig"]["RestartPolicy"];
        ensure!(
            config::name(item)? == self.name
                && (policy == &self.restart
                    || (restart_disabled(policy) && restart_disabled(&self.restart))),
            "replacement name or restart policy changed"
        );
        if self.start_new {
            ensure!(
                item["State"]["Running"] == true
                    && item["State"]["Status"] == "running"
                    && healthy(item),
                "replacement is not healthy"
            );
        } else {
            ensure!(
                item["State"]["Running"] == false && item["State"]["Status"] == "created",
                "the replacement did not remain stopped"
            );
        }
        Ok(())
    }

    pub(super) async fn switch(
        &mut self,
        layout: &Layout,
        engine: &Engine,
        source: &Value,
        spec: Value,
        expected: super::CheckedImage<'_>,
        publish: &mut (dyn FnMut(&'static str) + Send),
    ) -> Result<()> {
        let id = engine.create(&self.stage(), spec.clone()).await?;
        self.candidate = Some(id.clone());
        self.save(layout)?;
        let candidate = engine.inspect(&id).await?;
        self.check_staging(&candidate)?;
        expected.verify(&candidate)?;
        super::verification::created(source, &spec, &candidate)?;
        if let Some(swap) = &self.volume_swap {
            swap.check(engine, Some(&id)).await?;
        }
        ensure!(
            engine.find(&self.backup()).await?.is_none(),
            "the backup name is already in use"
        );
        ensure!(
            config::revision(&engine.inspect(&self.original).await?)? == config::revision(source)?,
            "the original container changed before cutover"
        );
        self.phase = Phase::Switching;
        self.save(layout)?;
        publish("container.switching");
        if !restart_disabled(&self.restart) {
            engine
                .restart_policy(&self.original, &restart_off())
                .await?;
        }
        if self.running {
            engine.stop(&self.original).await?;
        }
        // A stop may take minutes. Recheck both names before renaming either ID.
        let old = self.source(engine).await?;
        ensure!(
            config::name(&old)? == self.name
                && stopped(&old)
                && restart_disabled(&old["HostConfig"]["RestartPolicy"]),
            "the original container changed during cutover"
        );
        self.check_staging(&engine.inspect(&id).await?)?;
        if let Some(swap) = &self.volume_swap {
            swap.check(engine, Some(&id)).await?;
        }
        engine.rename(&self.original, &self.backup()).await?;
        engine.rename(&id, &self.name).await?;
        // Leave automatic restarts off until the first start has passed its checks.
        let started = if self.start_new {
            publish("container.checking");
            engine.start(&id).await?;
            Some(wait_healthy(engine, &id, &self.name).await?["State"]["StartedAt"].clone())
        } else {
            None
        };
        if !restart_disabled(&self.restart) {
            engine.restart_policy(&id, &self.restart).await?;
        }
        let new = engine.inspect(&id).await?;
        self.check_replacement(&new)?;
        ensure!(
            started.is_none_or(|stamp| new["State"]["StartedAt"] == stamp),
            "replacement restarted during cutover"
        );
        if self.start_new {
            super::verification::running(&spec, &new)?;
        }
        if let Some(swap) = &self.volume_swap {
            swap.check(engine, Some(&id)).await?;
        }
        self.phase = Phase::Ready;
        self.save(layout)
    }

    async fn source(&self, engine: &Engine) -> Result<Value> {
        let old = engine
            .inspect(&self.original)
            .await
            .context("original container unavailable")?;
        let name = config::name(&old)?;
        ensure!(
            name == self.name || name == self.backup(),
            "original container renamed outside this operation"
        );
        ensure!(
            stopped(&old)
                || (self.running
                    && name == self.name
                    && old["State"]["Status"] == "running"
                    && old["State"]["Running"] == true),
            "the original container is not available for restoration"
        );
        Ok(old)
    }

    async fn discard_staged(&self, engine: &Engine) -> Result<()> {
        let stage = self.stage();
        let Some(item) = engine
            .find(self.candidate.as_deref().unwrap_or(&stage))
            .await?
        else {
            return Ok(());
        };
        // Only a crash before recording the create response needs lookup by
        // name. A different owner may have claimed that name in the meantime.
        if self.candidate.is_none() && item["Config"]["Labels"][config::OWNER] != self.revision {
            return Ok(());
        }
        check_owner(self, &item)?;
        ensure!(
            config::name(&item)? == stage && stopped(&item),
            "the staging container was renamed or started"
        );
        let id = item["Id"].as_str().context("missing replacement ID")?;
        engine.remove_stopped(id).await
    }

    pub(super) async fn restore(&mut self, layout: &Layout, engine: &Engine) -> Result<()> {
        // Preparation never changes the source. In particular, a failed revision
        // check must not undo an operator's concurrent stop or restart change.
        if self.phase == Phase::Preparing {
            self.discard_staged(engine).await?;
            return self.clear(layout);
        }
        let id = self
            .candidate
            .as_deref()
            .context("missing replacement ID")?;
        let stage = self.stage();
        let candidate = engine.find(id).await?;
        if let Some(new) = &candidate {
            check_owner(self, new)?;
            if config::name(new)? != stage {
                ensure!(
                    engine.find(&stage).await?.is_none(),
                    "the staging name is already in use"
                );
            }
        }
        // Finishing is written before DELETE. Recovery is still possible if the
        // operation was interrupted while the backup was intact. A missing,
        // removing or dead backup must never cause us to stop the live service.
        let old = self.source(engine).await?;
        if let Some(swap) = &self.volume_swap {
            swap.check_original(engine).await?;
        }
        if self.phase == Phase::Finishing {
            ensure!(
                config::name(&old)? == self.backup() && stopped(&old),
                "the backup is no longer available for rollback"
            );
        }
        self.phase = Phase::Restoring;
        self.save(layout)?;
        if let Some(new) = &candidate {
            if !restart_disabled(&new["HostConfig"]["RestartPolicy"]) {
                engine.restart_policy(id, &restart_off()).await?;
            }
            if new["State"]["Running"] == true {
                engine.stop(id).await?;
            }
            if let Some(current) = engine.find(id).await? {
                check_owner(self, &current)?;
                ensure!(stopped(&current), "replacement is still active");
                if config::name(&current)? != stage {
                    engine.rename(id, &stage).await?;
                }
            }
        }
        let old = self.source(engine).await?;
        if config::name(&old)? != self.name {
            engine.rename(&self.original, &self.name).await?;
        }
        if old["HostConfig"]["RestartPolicy"] != self.restart {
            engine.restart_policy(&self.original, &self.restart).await?;
        }
        let restored = if self.running {
            if old["State"]["Running"] != true {
                engine.start(&self.original).await?;
            }
            wait_healthy(engine, &self.original, &self.name)
                .await
                .context("verify the restored container")?
        } else {
            self.source(engine).await?
        };
        ensure!(
            config::name(&restored)? == self.name
                && restored["State"]["Running"] == self.running
                && restored["HostConfig"]["RestartPolicy"] == self.restart,
            "original container name, state or restart policy not restored"
        );
        // The health check can take two minutes. Never delete from a stale
        // pre-check if someone has renamed or started the candidate since.
        self.discard_staged(engine).await?;
        self.clear(layout)
    }

    pub(super) async fn finish(&mut self, layout: &Layout, engine: &Engine) -> Result<()> {
        ensure!(
            matches!(self.phase, Phase::Ready | Phase::Finishing),
            "replacement was interrupted; restore the original"
        );
        let id = self
            .candidate
            .as_deref()
            .context("missing replacement ID")?;
        let new = engine.inspect(id).await?;
        check_owner(self, &new)?;
        if engine.find(&self.original).await?.is_none() {
            // DELETE can succeed without the client receiving the response.
            // Release the surviving container for repair even if it has since failed.
            self.clear(layout)?;
            return self
                .check_replacement(&new)
                .context("the original was already removed");
        }
        self.check_replacement(&new)?;
        if self.start_new && new["State"]["Health"]["Status"] != "healthy" {
            // A single running snapshot can fall between failures in a restart loop.
            self.check_replacement(&wait_healthy(engine, id, &self.name).await?)?;
        }
        let old = self.source(engine).await?;
        ensure!(
            config::name(&old)? == self.backup() && stopped(&old),
            "backup is active or has changed"
        );
        if let Some(swap) = &self.volume_swap {
            swap.check(engine, Some(id)).await?;
        }
        self.phase = Phase::Finishing;
        self.save(layout)?;
        engine.remove_stopped(&self.original).await?;
        self.clear(layout)
    }
}
