//! Bounded background observations. Never infer a running service from an install row.
use crate::{catalog::ContainerAdvancedConfig, state::AppState};
use anyhow::{Context, Result, ensure};
use futures_util::{StreamExt, stream};
use jiff::Timestamp;
use rusqlite::params;
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

static PROBING: AtomicBool = AtomicBool::new(false);
struct Lease;
impl Drop for Lease {
    fn drop(&mut self) {
        PROBING.store(false, Ordering::Release);
    }
}

pub(super) fn visible_status(raw: &str, checked: i64) -> String {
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

async fn output(cmd: &mut Command, limit: u64) -> Result<String> {
    use std::process::Stdio;
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut pipe = child
        .stdout
        .take()
        .context("missing probe output")?
        .take(8193);
    let mut buf = Vec::new();
    tokio::time::timeout(Duration::from_secs(limit), async {
        pipe.read_to_end(&mut buf).await?;
        ensure!(buf.len() <= 8192, "probe output too large");
        ensure!(child.wait().await?.success(), "probe command failed");
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("probe timeout")??;
    Ok(String::from_utf8(buf)?.trim().to_owned())
}

fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && !s.starts_with('-')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.@".contains(&c))
}

async fn container_status(name: &str) -> Option<&'static str> {
    if !valid_name(name) {
        return None;
    }
    let mut cmd = Command::new("docker");
    cmd.args([
        "container",
        "inspect",
        "--format",
        "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
        name,
    ]);
    match output(&mut cmd, 3).await.ok()?.as_str() {
        "running unhealthy" | "dead" => Some("error"),
        "running" | "running healthy" => Some("running"),
        "running starting" | "restarting" => Some("starting"),
        "paused" => Some("paused"),
        "exited" | "created" => Some("stopped"),
        _ => None,
    }
}

async fn system_status(units: Vec<String>) -> Option<&'static str> {
    for unit in units {
        if !valid_name(&unit) {
            continue;
        }
        let mut cmd = Command::new("systemctl");
        cmd.args([
            "show",
            "--no-pager",
            "-p",
            "LoadState",
            "-p",
            "ActiveState",
            "--",
            &unit,
        ]);
        let result = output(&mut cmd, 3).await.ok()?;
        if result.lines().any(|s| s == "LoadState=not-found") {
            continue;
        }
        match result.lines().find_map(|s| s.strip_prefix("ActiveState=")) {
            Some("active" | "reloading") => return Some("running"),
            Some("activating") => return Some("starting"),
            Some("failed") => return Some("error"),
            Some("inactive") => return Some("stopped"),
            _ => continue,
        }
    }
    None
}

async fn observe(state: &AppState, inst: Instance) -> Result<()> {
    let _lock = crate::ops::lock_resource(&format!("app:{}", inst.package)).await;
    let answer = if inst.deployment == "container" {
        let _docker = crate::ops::lock_resource("docker").await;
        container_status(&inst.container).await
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
            return Ok(());
        }
        system_status(units).await
    };
    let now = Timestamp::now().as_second();
    state.db.with_conn(|c| {
        c.execute(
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
        Ok(())
    })
}

pub async fn probe_all_installed(state: &AppState) {
    if !state.full_host_access || PROBING.swap(true, Ordering::AcqRel) {
        return;
    }
    let _lease = Lease;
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
    let rows = match rows {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("load probe targets: {e}");
            return;
        }
    };
    stream::iter(rows)
        .for_each_concurrent(4, |row| async move {
            if let Err(err) = observe(state, row).await {
                tracing::warn!("service probe: {err}");
            }
        })
        .await;
}

/// The package's detect contract prints status, version and optionally latest version as TSV.
/// This runs only as part of an authorized action, using the very same package and instance.
pub(super) async fn detect(
    root: &Path,
    dir: &Path,
    deployment: &str,
    version: &str,
    instance: &str,
    container: &str,
) -> Result<(String, String)> {
    let mut cmd = Command::new("bash");
    cmd.arg(dir.join("run.sh"))
        .arg("detect")
        .current_dir(dir)
        .env("ARMILORE_ROOT", root)
        .env("ARMILORE_DEPLOYMENT", deployment)
        .env("ARMILORE_VERIFY_VERSION", version)
        .env("ARMILORE_APP_VERSION", version)
        .env("ARG_VERSION", version)
        .env("ARMILORE_INSTANCE_NAME", instance)
        .env("ARMILORE_CONTAINER_NAME", container)
        .env("CHECK_UPDATES", "0");
    if version.is_empty() {
        cmd.env_remove("ARG_VERSION");
    }
    let response = output(&mut cmd, 8).await?;
    let mut fields = response.lines().next().unwrap_or_default().split('\t');
    let status = fields.next().unwrap_or_default().trim();
    ensure!(
        matches!(
            status,
            "running" | "stopped" | "installed" | "absent" | "error" | "unknown"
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
