//! Docker engine inventory and revision-checked daemon configuration updates.
mod config;
mod secrets;
mod service;
mod socket;
use anyhow::{Context, Result, bail, ensure};
pub use config::DaemonConfig;
use config::{Document, document};
use serde_json::{Value, json};
pub use service::ServiceAction;
use std::{
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

const DAEMON_JSON_PATH: &str = "/etc/docker/daemon.json";
const MAX_CONFIG: usize = 1024 * 1024;

fn current(path: &Path) -> Result<Option<String>> {
    match path.symlink_metadata() {
        Ok(m) => {
            ensure!(
                m.is_file() && m.len() <= MAX_CONFIG as u64,
                "expected a regular Docker configuration file up to 1 MiB"
            );
            Ok(Some(
                crate::ops::reader::text(path).context("cannot read daemon.json")?,
            ))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn executable(name: &str) -> Option<PathBuf> {
    [
        "/usr/local/bin",
        "/usr/bin",
        "/usr/local/sbin",
        "/usr/sbin",
        "/bin",
        "/sbin",
    ]
    .iter()
    .map(|dir| Path::new(dir).join(name))
    .find(|path| {
        path.metadata().is_ok_and(|m| {
            m.is_file() && m.uid() == 0 && m.mode() & 0o111 != 0 && m.mode() & 0o022 == 0
        })
    })
}

#[derive(PartialEq)]
struct Files {
    raw: Option<String>,
    drop_in: Option<String>,
}

impl Files {
    fn read() -> Result<Self> {
        Ok(Self {
            raw: current(Path::new(DAEMON_JSON_PATH))?,
            drop_in: current(Path::new(socket::DROP_IN))?,
        })
    }

    fn revision(&self) -> String {
        let revision = self
            .raw
            .as_deref()
            .map(crate::auth::sha256_hex)
            .unwrap_or_else(|| "missing".into());
        match &self.drop_in {
            Some(content) => crate::auth::sha256_hex(format!("{revision}:{content}")),
            None => revision,
        }
    }

    fn document(&self) -> Result<Document> {
        document(self.raw.as_deref().unwrap_or_default())
    }

    fn basic(&self, obj: &Document) -> Result<DaemonConfig> {
        let mut cfg = config::read(obj)?;
        if let Some(host) = socket::managed(self.drop_in.as_deref())? {
            cfg.socket = host;
        }
        Ok(cfg)
    }
}

// Never forward the full info document: it can contain proxy credentials and host details.
fn add_engine_fields(data: &mut Value, info: &Value) {
    let compose_version = info["ClientInfo"]["Plugins"]
        .as_array()
        .and_then(|plugins| plugins.iter().find(|p| p["Name"] == "compose"))
        .and_then(|plugin| plugin["Version"].as_str());
    data["compose_version"] = json!(compose_version);
    for (field, key) in [
        ("server_version", "ServerVersion"),
        ("storage_driver", "Driver"),
        ("cgroup_driver", "CgroupDriver"),
        ("cgroup_version", "CgroupVersion"),
        ("docker_root_dir", "DockerRootDir"),
    ] {
        data[field] = json!(info[key].as_str());
    }
}

pub async fn read_daemon_config() -> Result<Value> {
    let files = Files::read()?;
    let safe = secrets::masked(&files.document()?)?;
    let service = service::status().await.unwrap_or_else(|_| "unknown".into());
    let mut data = json!({
        "revision":files.revision(),
        "config":files.basic(&safe)?,
        "raw":serde_json::to_string_pretty(&safe)?,
        "service":service,
        "server_version":null,
        "nvidia_runtime":executable("nvidia-container-runtime").is_some(),
        "nvidia_ctk":executable("nvidia-ctk").is_some(),
    });
    if service == "active"
        && let Ok(raw) = socket::probe(socket::DEFAULT, "info", "{{json .}}").await
        && let Ok(info) = serde_json::from_str::<Value>(&raw)
    {
        add_engine_fields(&mut data, &info);
    }
    Ok(data)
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
    let files = Files::read()?;
    let mut cfg = files.basic(&secrets::masked(&files.document()?)?)?;
    if cfg
        .registry_mirrors
        .iter()
        .any(|existing| registry_origin(existing).is_ok_and(|normalized| normalized == origin))
    {
        return Ok(());
    }
    cfg.registry_mirrors.insert(0, origin);
    save_daemon_config(Edit::Basic(&cfg), &files.revision(), None, true).await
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
            // dockerd diagnostics may quote proxy passwords or logging tokens.
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await
    .context("Docker configuration validation timed out")?
    .context("cannot run dockerd --validate")?;
    ensure!(
        result.success(),
        "dockerd --validate rejected the configuration; check Docker options and their types"
    );
    Ok(())
}

pub enum Edit<'a> {
    Basic(&'a DaemonConfig),
    Raw(&'a str),
}

pub async fn save_daemon_config(
    edit: Edit<'_>,
    expected: &str,
    confirmed_root: Option<&str>,
    restart: bool,
) -> Result<()> {
    let files = Files::read()?;
    ensure!(
        files.revision() == expected,
        "daemon.json changed; reload the editor before saving"
    );
    let original = files.document()?;
    let (mut next, host) = match edit {
        Edit::Basic(cfg) => (
            config::merge(secrets::masked(&original)?, cfg)?,
            Some(cfg.socket.as_str()),
        ),
        Edit::Raw(raw) => {
            ensure!(
                !raw.trim().is_empty() && raw.len() <= MAX_CONFIG,
                "daemon.json must be a non-empty JSON object up to 1 MiB"
            );
            (document(raw)?, None)
        }
    };
    secrets::restore(&mut next, &original)?;
    config::check(&original, &next, confirmed_root)?;
    let managed = socket::managed(files.drop_in.as_deref())?;
    let change = socket::plan(&original, &mut next, managed.as_deref(), host, restart).await?;
    let content = serde_json::to_string_pretty(&next)? + "\n";
    ensure!(content.len() <= MAX_CONFIG, "daemon.json exceeds 1 MiB");
    let path = Path::new(DAEMON_JSON_PATH);
    validate(path, &content).await?;
    let snapshot = if restart {
        Some(service::Snapshot::capture().await?)
    } else {
        None
    };

    let override_file = change.as_ref().and_then(|c| c.drop_in.as_deref());
    let mut paths = vec![path];
    let mut writes = vec![(path, content.as_bytes())];
    if let Some(text) = override_file {
        let path = Path::new(socket::DROP_IN);
        paths.push(path);
        writes.push((path, text.as_bytes()));
    }
    let mut backup = crate::ops::FileBackup::capture_optional(&paths)?;
    ensure!(
        Files::read()? == files,
        "daemon.json changed during validation; reload before saving"
    );
    if let Err(err) = backup.apply_writes(&writes) {
        backup
            .rollback()
            .with_context(|| format!("{err:#}; failed to restore Docker configuration"))?;
        return Err(err);
    }
    let Some(snapshot) = snapshot else {
        return Ok(());
    };
    let reload = override_file.is_some();
    let result = async {
        service::restart(reload).await?;
        if let Some(update) = change.as_ref() {
            update.verify().await?;
        }
        Ok::<_, anyhow::Error>(())
    }
    .await;
    if let Err(first) = result {
        let saved = Files::read()?;
        ensure!(
            saved.raw.as_deref() == Some(content.as_str())
                && saved.drop_in.as_deref() == override_file.or(files.drop_in.as_deref()),
            "{first:#}; Docker configuration changed externally, rollback skipped"
        );
        backup
            .rollback()
            .with_context(|| format!("{first:#}; failed to restore Docker configuration"))?;
        if let Err(recovery) = snapshot.restore(reload).await {
            bail!(
                "{first:#}; Docker configuration restored but service recovery failed: {recovery:#}"
            );
        }
        bail!("{first:#}; restored the previous Docker configuration and service state");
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

async fn count_resources(kind: &str) -> Option<usize> {
    super::run(&[kind, "ls", "--quiet"], 5, 4 * 1024 * 1024)
        .await
        .ok()
        .map(|lines| lines.lines().count())
}

pub async fn overview(layout: &crate::config::Layout, include_usage: bool) -> Value {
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
    let (networks, volumes, projects, usage) = tokio::join!(
        count_resources("network"),
        count_resources("volume"),
        async {
            super::compose::projects(&layout.docker_dir.join("compose"))
                .await
                .ok()
                .map(|items| items.len())
        },
        async {
            if include_usage {
                Some(disk_usage().await)
            } else {
                None
            }
        },
    );
    let mut data = json!({
        "available": true,
        "networks": networks,
        "volumes": volumes,
        "compose_projects": projects,
        "containers": v["Containers"].as_u64(),
        "containers_running": v["ContainersRunning"].as_u64(),
        "containers_paused": v["ContainersPaused"].as_u64(),
        "containers_stopped": v["ContainersStopped"].as_u64(),
        "images": v["Images"].as_u64(),
        "disk_usage": []
    });
    add_engine_fields(&mut data, &v);
    if let Some(usage) = usage {
        match usage {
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
        let existing = document(
            r#"{"debug": false, "metrics-addr": "127.0.0.1:9323",
            "exec-opts":["native.cgroupdriver=cgroupfs","native.other=keep"],
            "log-opts":{"compress":"true"},"runtimes":{"other":{"path":"/bin/other"}}}"#,
        )
        .unwrap();
        let cfg = DaemonConfig {
            registry_mirrors: vec!["https://mirror.example.com".into()],
            insecure_registries: vec!["10.0.0.5:5000".into()],
            live_restore: true,
            ipv6: false,
            log_driver: "json-file".into(),
            log_max_size: "100m".into(),
            log_max_file: "5".into(),
            data_root: "/opt/armilore/docker/engine".into(),
            cgroup_driver: "systemd".into(),
            debug: true,
            iptables: false,
            ..config::read(&existing).unwrap()
        };
        let val = config::merge(existing.clone(), &cfg).unwrap();
        assert!(config::check(&existing, &val, None).is_err());
        config::check(&existing, &val, Some(&cfg.data_root)).unwrap();
        assert_eq!(val["metrics-addr"], "127.0.0.1:9323");
        assert_eq!(val["debug"], true);
        assert_eq!(val["iptables"], false);
        assert_eq!(
            val["exec-opts"],
            json!(["native.other=keep", "native.cgroupdriver=systemd"])
        );
        assert_eq!(val["runtimes"], existing["runtimes"]);
        assert_eq!(val["log-opts"]["compress"], "true");
        assert_eq!(val["live-restore"], true);
        assert_eq!(val["log-opts"]["max-size"], "100m");

        let bad = DaemonConfig {
            registry_mirrors: vec!["ftp://bad.mirror".into()],
            ..cfg
        };
        assert!(config::merge(Document::new(), &bad).is_err());
    }

    #[test]
    fn masks_credentials_without_losing_them_during_raw_edits() {
        let original = document(
            r#"{"proxies":{"http-proxy":"https://user:pass@example.com"},
            "log-opts":{"splunk-token":"private"}}"#,
        )
        .unwrap();
        let mut safe = secrets::masked(&original).unwrap();
        let visible = serde_json::to_string(&safe).unwrap();
        assert!(!visible.contains("user:pass") && !visible.contains("private"));
        secrets::restore(&mut safe, &original).unwrap();
        assert_eq!(safe, original);
    }

    #[test]
    fn raw_edits_cannot_bypass_safety_checks() {
        let old = document(r#"{"data-root":"/srv/docker","tlsverify":true}"#).unwrap();
        for raw in [
            r#"{"tlsverify":true}"#,
            r#"{"data-root":"/srv/docker","tlsverify":false}"#,
            r#"{"data-root":"/srv/docker","tlsverify":true,"Hosts":["tcp://0.0.0.0:2375"]}"#,
            r#"{"data-root":"/srv/docker","tlsverify":true,"fixed-cidr-v6":"10.0.0.0/8"}"#,
        ] {
            assert!(config::check(&old, &document(raw).unwrap(), None).is_err());
        }
    }
}
