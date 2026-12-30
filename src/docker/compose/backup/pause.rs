//! Stop dependants first, restart dependencies first. Never use compose up
//! here: it would also start replicas that were stopped before this task.
use super::{Engine, Member, Plan, field, review};
use crate::{backups::jobs, docker::run, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, time::Duration};

const KEY: &str = "compose_backup_resume";

#[derive(Serialize, Deserialize)]
pub(crate) struct Pending {
    task: i64,
    name: String,
    policy: String,
    stops: Vec<(Member, i64)>,
}

impl Plan {
    pub(crate) fn pending(&self, task: i64) -> Pending {
        Pending {
            task,
            name: self.manifest.name.clone(),
            policy: self.policy.clone(),
            stops: Vec::new(),
        }
    }
    pub(crate) async fn confirm(&self, state: &AppState, stopped: bool) -> Result<()> {
        let live = review(state, &self.manifest.name).await?;
        if !stopped {
            ensure!(
                live.revision == self.revision,
                "project changed before backup"
            );
            return Ok(());
        }
        let mut expected = self.manifest.members.clone();
        for m in &mut expected {
            if m.status == "running" {
                m.status = "exited".into();
            }
        }
        ensure!(
            live.policy == self.policy && expected == live.manifest.members,
            "deployment changed while copying Compose data"
        );
        Ok(())
    }
    pub(crate) async fn pause(&self, state: &AppState, pending: &mut Pending) -> Result<()> {
        ensure!(
            state.db.get_setting(KEY)?.is_none(),
            "a previous Compose backup still needs recovery"
        );
        self.confirm(state, false).await?;
        let engine = Engine::connect().await?;
        for service in self.order.iter().rev() {
            for m in self
                .manifest
                .members
                .iter()
                .filter(|m| m.service == *service && m.status == "running")
            {
                let live = engine.inspect(&m.id).await?;
                ensure!(
                    live["State"]["Status"] == "running" && live["State"]["StartedAt"] == m.started,
                    "replica changed before backup: {}",
                    m.name
                );
                jobs::append_stage(state, pending.task, "stopping", &m.name)?;
                pending
                    .stops
                    .push((m.clone(), Timestamp::now().as_second()));
                if let Err(err) = state.db.set_setting(KEY, &serde_json::to_string(&pending)?) {
                    pending.stops.pop();
                    return Err(err);
                }
                run(&["container", "stop", "--time", "90", &m.id], 105, 4096).await?;
                let live = engine.inspect(&m.id).await?;
                ensure!(
                    live["State"]["ExitCode"] != 137
                        && live["State"]["Status"] == "exited"
                        && live["State"]["StartedAt"] == m.started,
                    "could not confirm graceful shutdown of {}",
                    m.name
                );
            }
        }
        self.confirm(state, true).await
    }
}

async fn start(
    engine: &Engine,
    name: &str,
    m: &Member,
    requested: i64,
    recovering: bool,
) -> Result<()> {
    let deadline = tokio::time::Instant::now()
        + Duration::from_secs(
            105u64.saturating_sub(Timestamp::now().as_second().saturating_sub(requested) as u64),
        );
    loop {
        let live = engine.inspect(&m.id).await?;
        ensure!(
            live["Image"] == m.image
                && live["Config"]["Labels"]["com.docker.compose.project"] == name
                && live["Config"]["Labels"]["com.docker.compose.service"] == m.service,
            "deployment identity changed"
        );
        let status = field(&live["State"], "Status")?;
        if status == "running" {
            if !recovering
                || live["State"]["StartedAt"] != m.started
                || tokio::time::Instant::now() >= deadline
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        ensure!(
            status == "exited" && live["State"]["StartedAt"] == m.started,
            "replica changed after stop"
        );
        if recovering {
            let finished = field(&live["State"], "FinishedAt")?
                .parse::<Timestamp>()?
                .as_second();
            ensure!(
                (0..=105).contains(&finished.saturating_sub(requested))
                    && (0..=86400)
                        .contains(&Timestamp::now().as_second().saturating_sub(requested)),
                "stop request is stale"
            );
        }
        engine.start(&m.id).await?;
        ensure!(
            engine.inspect(&m.id).await?["State"]["Status"] == "running",
            "replica did not start"
        );
        return Ok(());
    }
}

// Starting a container is not proof that its database is ready. Wait only
// for health gates declared by this project, never start a previously idle
// dependency, and do not hold unrelated projects indefinitely.
async fn wait_for_health(
    engine: &Engine,
    members: &[&Member],
    budget: &mut Duration,
) -> Result<()> {
    let started = tokio::time::Instant::now();
    let ready = async {
        loop {
            let mut pending = false;
            for member in members {
                let current = engine.inspect(&member.id).await?;
                ensure!(
                    current["State"]["Status"] == "running",
                    "{} is not running",
                    member.name
                );
                pending |= current["State"]["Health"]["Status"] != "healthy";
            }
            if !pending {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    };
    let result = tokio::time::timeout(*budget, ready).await;
    *budget = budget.saturating_sub(started.elapsed());
    result.context("dependency health check timed out")?
}

impl Pending {
    async fn restart(&self, state: &AppState, recovering: bool) -> Result<()> {
        if self.stops.is_empty() {
            return Ok(());
        }
        let mut engine = Engine::connect().await;
        if recovering {
            for _ in 0..4 {
                if engine.is_ok() {
                    break;
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
                engine = Engine::connect().await;
            }
        }
        let engine = engine.context("cannot contact Docker to restart Compose services")?;
        if recovering {
            let current = review(state, &self.name).await?;
            ensure!(
                current.policy == self.policy
                    && self
                        .stops
                        .iter()
                        .all(|(stopped, _)| current
                            .manifest
                            .members
                            .iter()
                            .any(|m| m.id == stopped.id
                                && m.service == stopped.service
                                && m.image == stopped.image)),
                "Compose deployment changed since the interrupted backup; inspect it before restarting"
            );
        }
        let mut errors = Vec::new();
        let mut health_budget = Duration::from_secs(90);
        let mut checked = BTreeSet::new();
        let mut failed = BTreeSet::new();
        for (m, requested) in self.stops.iter().rev() {
            for dependency in &m.wait_for {
                if !checked.insert(dependency.as_str()) {
                    continue;
                }
                let replicas = self
                    .stops
                    .iter()
                    .map(|(member, _)| member)
                    .filter(|member| member.service == *dependency)
                    .collect::<Vec<_>>();
                if !replicas.is_empty()
                    && let Err(err) = wait_for_health(&engine, &replicas, &mut health_budget).await
                {
                    failed.insert(dependency.as_str());
                    errors.push(format!("{dependency}: {err:#}"));
                }
            }
            if let Some(dep) = m.wait_for.iter().find(|d| failed.contains(d.as_str())) {
                errors.push(format!("{} not started: {dep} is not healthy", m.name));
                continue;
            }
            if !recovering {
                let _ = jobs::append_stage(state, self.task, "resuming", &m.name);
            }
            match start(&engine, &self.name, m, *requested, recovering).await {
                Ok(()) if !recovering => {
                    let _ = jobs::append_stage(state, self.task, "resumed", &m.name);
                }
                Ok(()) => {}
                Err(err) => errors.push(format!("{}: {err:#}", m.name)),
            }
        }
        ensure!(errors.is_empty(), "{}", errors.join(", "));
        Ok(())
    }

    pub(crate) async fn finish(self, state: &AppState) -> Result<()> {
        if self.stops.is_empty() {
            return Ok(());
        }
        let result = self.restart(state, false).await;
        if let Err(err) = &result {
            let _ = jobs::append_stage(state, self.task, "resume_failed", &format!("{err:#}"));
        }
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "DELETE FROM settings WHERE key=?1 AND json_extract(value,'$.task')=?2",
                params![KEY, self.task],
            )?;
            Ok(())
        }) {
            tracing::error!("clear Compose backup recovery: {err:#}");
        }
        result
    }
}

pub(crate) async fn resume_interrupted(state: &AppState) -> Result<()> {
    let Some(raw) = state.db.get_setting(KEY)? else {
        return Ok(());
    };
    let pending: Pending = serde_json::from_str(&raw)?;
    ensure!(
        super::project_name(&pending.name)
            && super::hex_id(&pending.policy)
            && pending
                .stops
                .iter()
                .all(|(m, _)| super::hex_id(&m.id) && m.status == "running"),
        "invalid Compose recovery"
    );
    let status: String = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT COALESCE((SELECT status FROM tasks WHERE id=?1),'')",
            [pending.task],
            |r| r.get(0),
        )?)
    })?;
    ensure!(status != "running", "task reconciliation pending");
    let backup = ops::lock_resource("backup").await;
    let docker = ops::lock_resource("docker").await;
    let state = state.clone();
    tokio::spawn(async move {
        let _guards = (backup, docker);
        let line = if status == "interrupted" {
            match pending.restart(&state, true).await {
                Ok(()) => format!("\n[backup resumed] {}\n", pending.name),
                Err(err) => format!("\n[backup resume_failed] {err:#}\n"),
            }
        } else {
            String::new()
        };
        if let Err(err) = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='interrupted'",
                params![pending.task, line],
            )?;
            tx.execute(
                "DELETE FROM settings WHERE key=?1 AND value=?2",
                params![KEY, raw],
            )?;
            tx.commit()?;
            Ok(())
        }) {
            tracing::error!("finish interrupted Compose backup: {err:#}");
        }
    });
    Ok(())
}
