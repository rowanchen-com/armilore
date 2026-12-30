//! Bounded background observations. Never infer a running service from an install row.
use crate::ops::bounded_output;
use crate::{catalog::ContainerAdvancedConfig, state::AppState};
use anyhow::{Context, Result, ensure};
use futures_util::{StreamExt, stream};
use jiff::Timestamp;
use rusqlite::params;
use std::path::Path;
use tokio::process::Command;

pub(crate) fn visible_status(raw: &str, checked: i64) -> String {
    if raw == "installed" && checked > 0 {
        return "installed".into();
    }
    let age = Timestamp::now().as_second().saturating_sub(checked);
    if !(0..=180).contains(&age)
        || !matches!(
            raw,
            "running" | "stopped" | "error" | "installed" | "paused" | "absent" | "starting"
        )
    {
        return "unknown".into();
    }
    raw.to_owned()
}

struct Instance {
    id: i64,
    package: String,
    name: String,
    deployment: String,
    version: String,
    container: String,
    updated: i64,
}

fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && !s.starts_with('-')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.@".contains(&c))
}

pub(super) async fn has_image(id: &str) -> bool {
    let mut cmd = Command::new("docker");
    cmd.args(["image", "inspect", "--format", "{{.Id}}", id]);
    bounded_output(&mut cmd, 4)
        .await
        .is_ok_and(|found| found == id)
}

async fn container_status(name: &str, instance: &str) -> Option<&'static str> {
    if !valid_name(name) {
        return None;
    }
    let mut cmd = Command::new("docker");
    cmd.args([
        "container",
        "inspect",
        "--format",
        r#"{{index .Config.Labels "com.docker.compose.project"}}|{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"#,
        name,
    ]);
    let value = bounded_output(&mut cmd, 3).await.ok()?;
    let (project, status) = value.split_once('|')?;
    if project != format!("armilore-{instance}") {
        return Some("unknown");
    }
    match status {
        "running unhealthy" | "dead" => Some("error"),
        "running" | "running healthy" => Some("running"),
        "running starting" | "restarting" => Some("starting"),
        "paused" => Some("paused"),
        "exited" | "created" => Some("stopped"),
        _ => None,
    }
}

// Return the live state rather than the panel's cached status for operations that
// require a stopped service. Missing aliases are distinct from a failed query.
pub(crate) async fn unit_state(unit: &str) -> Result<Option<String>> {
    ensure!(valid_name(unit), "invalid service unit");
    let mut cmd = Command::new("systemctl");
    cmd.args([
        "show",
        "--no-pager",
        "-p",
        "LoadState",
        "-p",
        "ActiveState",
        "--",
        unit,
    ]);
    let result = bounded_output(&mut cmd, 3)
        .await
        .with_context(|| format!("cannot inspect {unit}"))?;
    if result.lines().any(|s| s == "LoadState=not-found") {
        return Ok(None);
    }
    let state = result
        .lines()
        .find_map(|s| s.strip_prefix("ActiveState="))
        .filter(|s| !s.is_empty())
        .context("missing service state")?;
    Ok(Some(state.to_owned()))
}

async fn system_status(units: Vec<String>) -> Option<&'static str> {
    for unit in units {
        match unit_state(&unit).await.ok()?.as_deref() {
            Some("active" | "reloading") => return Some("running"),
            Some("activating") => return Some("starting"),
            Some("failed") => return Some("error"),
            Some("inactive") => return Some("stopped"),
            _ => continue,
        }
    }
    None
}

async fn observe(state: &AppState, inst: Instance) -> Result<Option<(String, bool)>> {
    let Some(_lock) = crate::ops::try_lock_resource(&format!("app:{}", inst.package)) else {
        return Ok(None);
    };
    let answer = if inst.deployment == "container" {
        let Some(_docker) = crate::ops::try_lock_resource("docker") else {
            return Ok(None);
        };
        container_status(&inst.container, &inst.name).await
    } else {
        let catalog = state.catalog.clone();
        let (package, id, deployment, version) = (
            inst.package.clone(),
            inst.id,
            inst.deployment.clone(),
            inst.version.clone(),
        );
        let units = tokio::task::spawn_blocking(move || {
            catalog.service_units(&package, id, &deployment, &version)
        })
        .await??;
        if units.is_empty() {
            return Ok(None);
        }
        system_status(units).await
    };
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        let stored = c.execute(
            "UPDATE app_installs SET service_status=?1,last_probed_at=?2
            WHERE id=?3 AND updated_at=?4 AND name=?5 AND version=?6
              AND NOT EXISTS(SELECT 1 FROM tasks WHERE package=?7 AND status='running')",
            params![
                answer.unwrap_or("unknown"),
                now,
                inst.id,
                inst.updated,
                inst.name,
                inst.version,
                inst.package
            ],
        )?;
        if stored != 1 {
            return Ok(None);
        }
        let healthy = match answer {
            Some("running") => true,
            Some("stopped" | "error" | "paused") => false,
            _ => return Ok(None),
        };
        Ok(Some((inst.name, healthy)))
    })
}

/// One periodic worker owns the batch. Only actual observations accepted
/// by the instance record count towards a health rule's consecutive hits.
pub(crate) async fn probe_all_installed(state: &AppState) -> Result<Vec<(String, bool)>> {
    let rows=state.db.with_conn(|c|{
        let mut stmt=c.prepare("SELECT id,package,name,deployment,version,advanced_json,updated_at FROM app_installs
            WHERE NOT EXISTS(SELECT 1 FROM tasks WHERE package=app_installs.package AND status='running')
            ORDER BY last_probed_at,id")?;
        let rows=stmt.query_map([],|r|{
            let name:String=r.get(2)?;
            let container=serde_json::from_str::<ContainerAdvancedConfig>(&r.get::<_,String>(5)?)
                .ok().map(|cfg|cfg.container_name).filter(|s|!s.trim().is_empty()).unwrap_or_else(||format!("armilore-{name}"));
            Ok(Instance{id:r.get(0)?,package:r.get(1)?,name,deployment:r.get(3)?,version:r.get(4)?,container,updated:r.get(6)?})
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    });
    let mut checks = stream::iter(rows?)
        .map(|row| observe(state, row))
        .buffer_unordered(4);
    let mut observed = Vec::new();
    while let Some(outcome) = checks.next().await {
        match outcome {
            Ok(Some(item)) => observed.push(item),
            Ok(None) => {}
            Err(err) => tracing::warn!("service probe: {err}"),
        }
    }
    Ok(observed)
}

/// The detect contract returns local status and version as TSV. Upgrade choices come from the catalog.
/// This runs only as part of an authorized action, using the very same package and instance.
pub(super) async fn detect(
    root: &Path,
    dir: &Path,
    version: &str,
    instance: &str,
    container: &str,
) -> Result<(String, String)> {
    let mut cmd = Command::new("bash");
    cmd.arg(dir.join("run.sh"))
        .arg("detect")
        .current_dir(dir)
        .env("ARMILORE_ROOT", root)
        .env("ARMILORE_APP_VERSION", version)
        .env("ARMILORE_INSTANCE_NAME", instance)
        .env("ARMILORE_CONTAINER_NAME", container);
    let response = bounded_output(&mut cmd, 8).await?;
    let mut fields = response.lines().next().unwrap_or_default().split('\t');
    let status = fields.next().unwrap_or_default().trim();
    ensure!(
        matches!(
            status,
            "running"
                | "stopped"
                | "installed"
                | "absent"
                | "error"
                | "unknown"
                | "paused"
                | "starting"
        ),
        "unrecognized package detection result"
    );
    let version = fields.next().unwrap_or_default().trim();
    ensure!(
        version.len() <= 128 && !version.chars().any(char::is_control),
        "invalid detected version"
    );
    Ok((status.to_owned(), version.to_owned()))
}
