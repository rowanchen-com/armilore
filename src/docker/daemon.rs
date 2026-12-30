//! Docker engine inventory and revision-checked daemon configuration updates.
mod config;
use anyhow::{Context, Result, bail, ensure};
pub use config::DaemonConfig;
use config::{parse_daemon_json, validate_and_merge_daemon_json};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

const DAEMON_JSON_PATH: &str = "/etc/docker/daemon.json";

fn current(path: &Path) -> Result<Option<String>> {
    match path.symlink_metadata() {
        Ok(m) => {
            ensure!(
                m.is_file() && m.len() <= 1024 * 1024,
                "expected a regular daemon.json up to 1 MiB"
            );
            Ok(Some(
                fs::read_to_string(path).context("cannot read daemon.json")?,
            ))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
fn revision(raw: Option<&str>) -> String {
    raw.map(crate::auth::sha256_hex)
        .unwrap_or_else(|| "missing".into())
}

pub fn read_daemon_config() -> Result<Value> {
    let raw = current(Path::new(DAEMON_JSON_PATH))?;
    let config = parse_daemon_json(raw.as_deref().unwrap_or_default())?;
    Ok(json!({"revision":revision(raw.as_deref()),"config":config}))
}

pub(super) fn registry_origin(input: &str) -> Result<String> {
    let url = url::Url::parse(input).context("invalid Docker registry mirror URL")?;
    ensure!(
        input.len() <= 256
            && input.starts_with("https://")
            && !input.chars().any(|c| c.is_whitespace() || c.is_control())
            && !input.contains(['@', '\\'])
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.port() != Some(0)
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "use an HTTPS mirror origin such as https://mirror.example.com"
    );
    Ok(url.origin().ascii_serialization())
}

/// First-time setup shares the editor's validation, revision check and rollback.
pub(crate) async fn configure_registry_mirror(input: &str) -> Result<()> {
    let origin = registry_origin(input)?;
    let raw = current(Path::new(DAEMON_JSON_PATH))?;
    let mut cfg = parse_daemon_json(raw.as_deref().unwrap_or_default())?;
    if cfg
        .registry_mirrors
        .iter()
        .any(|existing| registry_origin(existing).is_ok_and(|normalized| normalized == origin))
    {
        return Ok(());
    }
    cfg.registry_mirrors.insert(0, origin);
    save_daemon_config(&cfg, &revision(raw.as_deref()), None, true).await
}

struct Candidate(PathBuf);
impl Drop for Candidate {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

async fn validate(path: &Path, content: &str) -> Result<()> {
    let draft = path.with_file_name(format!(".armilore-{}.json", uuid::Uuid::new_v4()));
    crate::ops::write_atomic(&draft, content.as_bytes())?;
    let draft = Candidate(draft);
    let result = tokio::time::timeout(
        Duration::from_secs(15),
        Command::new("dockerd")
            .args(["--validate", "--config-file"])
            .arg(&draft.0)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("Docker configuration validation timed out")?
    .context("cannot run dockerd --validate")?;
    ensure!(
        result.status.success(),
        "Docker rejected the configuration: {}",
        String::from_utf8_lossy(&result.stderr)
            .trim()
            .chars()
            .take(1024)
            .collect::<String>()
    );
    Ok(())
}

async fn restart_daemon() -> Result<()> {
    let result = tokio::time::timeout(
        Duration::from_secs(45),
        Command::new("systemctl")
            .args(["restart", "docker"])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("Docker restart timed out")??;
    ensure!(
        result.status.success(),
        "systemctl restart docker failed ({})",
        result.status
    );
    let status = tokio::time::timeout(
        Duration::from_secs(10),
        Command::new("systemctl")
            .args(["is-active", "--quiet", "docker"])
            .kill_on_drop(true)
            .status(),
    )
    .await
    .context("Docker status check timed out")??;
    ensure!(status.success(), "Docker is not active after restart");
    Ok(())
}

pub async fn save_daemon_config(
    cfg: &DaemonConfig,
    expected: &str,
    confirmed_root: Option<&str>,
    restart: bool,
) -> Result<()> {
    let path = Path::new(DAEMON_JSON_PATH);
    let existing = current(path)?;
    ensure!(
        revision(existing.as_deref()) == expected,
        "daemon.json changed; reload the editor before saving"
    );
    let raw = existing.as_deref().unwrap_or_default();
    if parse_daemon_json(raw)?.data_root != cfg.data_root.trim() {
        ensure!(
            confirmed_root == Some(cfg.data_root.trim()),
            "confirm the new Docker data directory"
        );
    }
    let next = validate_and_merge_daemon_json(raw, cfg)?;
    ensure!(next.len() <= 1024 * 1024, "daemon.json exceeds 1 MiB");
    validate(path, &next).await?;
    let mut backup = crate::ops::FileBackup::capture_optional(&[path])?;
    ensure!(
        current(path)? == existing,
        "daemon.json changed during validation; reload before saving"
    );
    backup.apply_writes(&[(path, next.as_bytes())])?;
    if restart && let Err(first) = restart_daemon().await {
        ensure!(
            current(path)?.as_deref() == Some(next.as_str()),
            "{first:#}; daemon.json changed externally, rollback skipped"
        );
        backup
            .rollback()
            .with_context(|| format!("{first:#}; failed to restore daemon.json"))?;
        if let Err(recovery) = restart_daemon().await {
            bail!("{first:#}; daemon.json restored but Docker could not restart: {recovery:#}");
        }
        bail!("{first:#}; restored the previous configuration and restarted Docker");
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub(crate) struct Requirements {
    pub engine: Option<String>,
    pub compose: Option<String>,
    pub can_setup: bool,
}

/// A failed inventory request alone does not tell us which component is missing.
pub(crate) async fn requirements(needs_compose: bool, local_admin: bool) -> Requirements {
    let (engine, compose) = tokio::join!(
        super::run(&["version", "--format", "{{.Server.Version}}"], 5, 4096),
        async {
            if !needs_compose {
                return None;
            }
            super::run(&["compose", "version", "--short"], 5, 4096)
                .await
                .ok()
                .filter(|s| !s.is_empty())
        },
    );
    let engine = engine.ok().filter(|s| !s.is_empty());
    let can_setup = local_admin
        && (engine.is_none() || (needs_compose && compose.is_none()))
        && crate::host::distro::detect().supported;
    Requirements {
        engine,
        compose,
        can_setup,
    }
}

pub async fn disk_usage() -> Result<Vec<Value>> {
    let raw = super::run(&["system", "df", "--format", "{{json .}}"], 25, 256 * 1024).await?;
    super::rows(&raw)
}

pub async fn overview(include_usage: bool) -> Value {
    let info = super::run(&["info", "--format", "{{json .}}"], 10, 512 * 1024).await;
    let Ok(raw_info) = info else {
        return json!({ "available": false });
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw_info) else {
        return json!({ "available": false });
    };
    if !v["ServerVersion"].is_string() {
        return json!({ "available": false });
    }
    let compose_version = v["ClientInfo"]["Plugins"]
        .as_array()
        .and_then(|plugins| plugins.iter().find(|p| p["Name"] == "compose"))
        .and_then(|plugin| plugin["Version"].as_str());
    let mut data = json!({
        "available": true,
        "server_version": v["ServerVersion"].as_str().unwrap_or(""),
        "compose_version": compose_version,
        "storage_driver": v["Driver"].as_str().unwrap_or(""),
        "cgroup_driver": v["CgroupDriver"].as_str().unwrap_or(""),
        "cgroup_version": v["CgroupVersion"].as_str().unwrap_or(""),
        "docker_root_dir": v["DockerRootDir"].as_str().unwrap_or(""),
        "containers": v["Containers"].as_u64(),
        "containers_running": v["ContainersRunning"].as_u64(),
        "containers_paused": v["ContainersPaused"].as_u64(),
        "containers_stopped": v["ContainersStopped"].as_u64(),
        "images": v["Images"].as_u64(),
        "disk_usage": []
    });
    if include_usage {
        match disk_usage().await {
            Ok(items) => data["disk_usage"] = Value::Array(items),
            Err(err) => {
                data["disk_usage"] = Value::Null;
                data["disk_usage_error"] = json!(err.to_string());
            }
        }
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_and_validates_daemon_json() {
        let existing = r#"{"debug": false, "metrics-addr": "127.0.0.1:9323"}"#;
        let cfg = DaemonConfig {
            registry_mirrors: vec!["https://mirror.example.com".into()],
            insecure_registries: vec!["10.0.0.5:5000".into()],
            live_restore: true,
            ipv6: false,
            log_driver: "json-file".into(),
            log_max_size: "100m".into(),
            log_max_file: "5".into(),
            data_root: "/opt/armilore/docker/engine".into(),
        };
        let merged = validate_and_merge_daemon_json(existing, &cfg).unwrap();
        let val: Value = serde_json::from_str(&merged).unwrap();
        assert_eq!(val["metrics-addr"], "127.0.0.1:9323");
        assert_eq!(val["live-restore"], true);
        assert_eq!(val["log-opts"]["max-size"], "100m");

        let bad = DaemonConfig {
            registry_mirrors: vec!["ftp://bad.mirror".into()],
            ..cfg
        };
        assert!(validate_and_merge_daemon_json("{}", &bad).is_err());
    }
}
