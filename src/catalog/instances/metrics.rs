//! Sample the verified container identity using the Docker inventory's sampler.
use crate::{catalog::deployment::container, docker, state::AppState};
use anyhow::{Context, Result};
use serde_json::{Value, json};

pub(crate) async fn usage(state: AppState, install: i64) -> Result<Value> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _slot = SLOTS.try_acquire().context("resource sampling busy")?;
    let (instance, advanced): (String, String) = state.db.with_conn(|db| {
        db.query_row(
            "SELECT name,advanced_json FROM app_installs WHERE id=?1 AND deployment='container'",
            [install],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .context("Compose instance not found")
    })?;
    let name = container::name(&instance, &serde_json::from_str(&advanced)?);
    let live = container::inspect(&name, &instance)
        .await?
        .context("application container not found")?;
    let sample = if live.status == "running" {
        let mut report = docker::sample(docker::StatsRequest {
            ids: vec![live.container_id.clone()],
        })
        .await?;
        report[&live.container_id].take()
    } else {
        Value::Null
    };
    Ok(json!({
        "container_name": name,
        "container_id": live.container_id,
        "status": live.status,
        "sample": sample,
    }))
}
