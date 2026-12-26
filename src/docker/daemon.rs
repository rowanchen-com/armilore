//! Docker engine overview (`docker info` / `system df`), `/etc/docker/daemon.json`
//! configuration editor with rollback, and curated Docker Compose template library.

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

const DAEMON_JSON_PATH: &str = "/etc/docker/daemon.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DaemonConfig {
    pub registry_mirrors: Vec<String>,
    pub insecure_registries: Vec<String>,
    pub live_restore: bool,
    pub ipv6: bool,
    pub log_driver: String,
    pub log_max_size: String,
    pub log_max_file: String,
    pub data_root: String,
}

pub fn parse_daemon_json(raw: &str) -> Result<DaemonConfig> {
    let val: Value = if raw.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(raw)?
    };
    let str_list = |key: &str| -> Vec<String> {
        val.get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    };
    let log_opts = val.get("log-opts").and_then(Value::as_object);
    Ok(DaemonConfig {
        registry_mirrors: str_list("registry-mirrors"),
        insecure_registries: str_list("insecure-registries"),
        live_restore: val
            .get("live-restore")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        ipv6: val.get("ipv6").and_then(Value::as_bool).unwrap_or(false),
        log_driver: val
            .get("log-driver")
            .and_then(Value::as_str)
            .unwrap_or("json-file")
            .to_string(),
        log_max_size: log_opts
            .and_then(|m| m.get("max-size"))
            .and_then(Value::as_str)
            .unwrap_or("50m")
            .to_string(),
        log_max_file: log_opts
            .and_then(|m| m.get("max-file"))
            .and_then(Value::as_str)
            .unwrap_or("3")
            .to_string(),
        data_root: val
            .get("data-root")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    })
}

pub fn validate_and_merge_daemon_json(existing_raw: &str, cfg: &DaemonConfig) -> Result<String> {
    let mut obj: Map<String, Value> = if existing_raw.trim().is_empty() {
        Map::new()
    } else {
        serde_json::from_str::<Value>(existing_raw)?
            .as_object()
            .cloned()
            .unwrap_or_default()
    };

    ensure!(
        cfg.registry_mirrors.len() <= 16,
        "too many registry mirrors"
    );
    let mut mirrors = Vec::new();
    for m in &cfg.registry_mirrors {
        let s = m.trim();
        if s.is_empty() {
            continue;
        }
        ensure!(
            (s.starts_with("https://") || s.starts_with("http://"))
                && s.len() <= 256
                && !s.chars().any(|c| c.is_whitespace() || c.is_control()),
            "invalid registry mirror URL: {s}"
        );
        mirrors.push(Value::String(s.to_string()));
    }
    if mirrors.is_empty() {
        obj.remove("registry-mirrors");
    } else {
        obj.insert("registry-mirrors".into(), Value::Array(mirrors));
    }

    ensure!(
        cfg.insecure_registries.len() <= 16,
        "too many insecure registries"
    );
    let mut insecure = Vec::new();
    for r in &cfg.insecure_registries {
        let s = r.trim();
        if s.is_empty() {
            continue;
        }
        ensure!(
            s.len() <= 256
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'/')),
            "invalid insecure registry: {s}"
        );
        insecure.push(Value::String(s.to_string()));
    }
    if insecure.is_empty() {
        obj.remove("insecure-registries");
    } else {
        obj.insert("insecure-registries".into(), Value::Array(insecure));
    }

    obj.insert("live-restore".into(), Value::Bool(cfg.live_restore));
    obj.insert("ipv6".into(), Value::Bool(cfg.ipv6));

    let driver = cfg.log_driver.trim();
    if !driver.is_empty() {
        ensure!(
            matches!(driver, "json-file" | "local" | "journald" | "none"),
            "unsupported log-driver: {driver}"
        );
        obj.insert("log-driver".into(), Value::String(driver.to_string()));
        if matches!(driver, "json-file" | "local") {
            let max_size = cfg.log_max_size.trim();
            let max_file = cfg.log_max_file.trim();
            ensure!(
                !max_size.is_empty()
                    && max_size.len() <= 16
                    && max_size.bytes().all(|b| b.is_ascii_alphanumeric()),
                "invalid log max-size"
            );
            ensure!(
                !max_file.is_empty()
                    && max_file.len() <= 4
                    && max_file.bytes().all(|b| b.is_ascii_digit()),
                "invalid log max-file"
            );
            obj.insert(
                "log-opts".into(),
                json!({ "max-size": max_size, "max-file": max_file }),
            );
        } else {
            obj.remove("log-opts");
        }
    }

    let data_root = cfg.data_root.trim();
    if !data_root.is_empty() {
        ensure!(
            data_root.starts_with('/')
                && !data_root.contains("..")
                && data_root.len() <= 256
                && !data_root
                    .chars()
                    .any(|c| c.is_control() || c.is_whitespace()),
            "invalid data-root path"
        );
        obj.insert("data-root".into(), Value::String(data_root.to_string()));
    } else {
        obj.remove("data-root");
    }

    Ok(serde_json::to_string_pretty(&Value::Object(obj))? + "\n")
}

pub fn read_daemon_config(full_host_access: bool) -> Result<Value> {
    let path = Path::new(DAEMON_JSON_PATH);
    let raw = if full_host_access && path.is_file() {
        fs::read_to_string(path).unwrap_or_else(|_| "{}".into())
    } else {
        "{}".into()
    };
    let parsed = parse_daemon_json(&raw)?;
    Ok(json!({
        "path": DAEMON_JSON_PATH,
        "editable": full_host_access,
        "exists": path.is_file(),
        "config": parsed,
        "raw": raw
    }))
}

pub async fn save_daemon_config(cfg: &DaemonConfig, restart: bool) -> Result<()> {
    let path = Path::new(DAEMON_JSON_PATH);
    let existing = if path.is_file() {
        fs::read_to_string(path).unwrap_or_default()
    } else {
        String::new()
    };
    let next_json = validate_and_merge_daemon_json(&existing, cfg)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut backup = crate::ops::FileBackup::capture_optional(&[path])?;
    backup.apply_writes(&[(path, next_json.as_bytes())])?;
    if restart {
        let out = tokio::time::timeout(
            Duration::from_secs(30),
            Command::new("systemctl")
                .args(["restart", "docker"])
                .kill_on_drop(true)
                .output(),
        )
        .await;
        let ok = matches!(out, Ok(Ok(ref o)) if o.status.success());
        if !ok {
            let _ = backup.rollback();
            let _ = Command::new("systemctl")
                .args(["restart", "docker"])
                .output()
                .await;
            anyhow::bail!("docker daemon restart failed; daemon.json rolled back");
        }
    }
    Ok(())
}

pub async fn disk_usage() -> Result<Vec<Value>> {
    let raw = super::run(&["system", "df", "--format", "{{json .}}"], 30, 256 * 1024).await?;
    super::rows(&raw)
}

pub async fn overview(include_usage: bool) -> Value {
    let info = super::run(&["info", "--format", "{{json .}}"], 10, 512 * 1024).await;
    let Ok(raw_info) = info else {
        return json!({ "available": false });
    };
    let v: Value = serde_json::from_str(&raw_info).unwrap_or_else(|_| json!({}));
    let df = if include_usage {
        disk_usage().await.unwrap_or_default()
    } else {
        Vec::new()
    };
    json!({
        "available": true,
        "server_version": v["ServerVersion"].as_str().unwrap_or(""),
        "storage_driver": v["Driver"].as_str().unwrap_or(""),
        "cgroup_driver": v["CgroupDriver"].as_str().unwrap_or(""),
        "cgroup_version": v["CgroupVersion"].as_str().unwrap_or(""),
        "docker_root_dir": v["DockerRootDir"].as_str().unwrap_or(""),
        "containers": v["Containers"].as_u64().unwrap_or(0),
        "containers_running": v["ContainersRunning"].as_u64().unwrap_or(0),
        "containers_paused": v["ContainersPaused"].as_u64().unwrap_or(0),
        "containers_stopped": v["ContainersStopped"].as_u64().unwrap_or(0),
        "images": v["Images"].as_u64().unwrap_or(0),
        "disk_usage": df
    })
}

pub fn compose_templates() -> Vec<Value> {
    vec![
        json!({
            "id": "nginx-static",
            "name": "Nginx Static Site",
            "category": "web",
            "description": "Lightweight Alpine Nginx container serving static assets.",
            "yaml": "services:\n  web:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - \"127.0.0.1:8080:80\"\n    volumes:\n      - ./html:/usr/share/nginx/html:ro\n"
        }),
        json!({
            "id": "postgres-pgadmin",
            "name": "PostgreSQL 17",
            "category": "database",
            "description": "PostgreSQL 17 with persistent named volume and healthcheck.",
            "yaml": "services:\n  postgres:\n    image: postgres:17-alpine\n    restart: unless-stopped\n    ports:\n      - \"127.0.0.1:5432:5432\"\n    environment:\n      POSTGRES_USER: app\n      POSTGRES_PASSWORD: change-me-strong\n      POSTGRES_DB: app\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n    healthcheck:\n      test: [\"CMD-SHELL\", \"pg_isready -U app\"]\n      interval: 10s\n      timeout: 5s\n      retries: 5\nvolumes:\n  pgdata:\n"
        }),
        json!({
            "id": "redis-cache",
            "name": "Redis 7 AOF",
            "category": "cache",
            "description": "Redis 7 with append-only persistence and password protection.",
            "yaml": "services:\n  redis:\n    image: redis:7-alpine\n    restart: unless-stopped\n    command: [\"redis-server\", \"--appendonly\", \"yes\", \"--requirepass\", \"change-me-strong\"]\n    ports:\n      - \"127.0.0.1:6379:6379\"\n    volumes:\n      - redisdata:/data\nvolumes:\n  redisdata:\n"
        }),
        json!({
            "id": "uptime-kuma",
            "name": "Uptime Kuma",
            "category": "monitoring",
            "description": "Self-hosted uptime monitoring dashboard.",
            "yaml": "services:\n  uptime-kuma:\n    image: louislam/uptime-kuma:1\n    restart: unless-stopped\n    ports:\n      - \"127.0.0.1:3001:3001\"\n    volumes:\n      - uptime_data:/app/data\nvolumes:\n  uptime_data:\n"
        }),
        json!({
            "id": "minio",
            "name": "MinIO S3 Storage",
            "category": "storage",
            "description": "S3-compatible object storage with Web Console on port 9001.",
            "yaml": "services:\n  minio:\n    image: minio/minio:latest\n    restart: unless-stopped\n    command: server /data --console-address \":9001\"\n    ports:\n      - \"127.0.0.1:9000:9000\"\n      - \"127.0.0.1:9001:9001\"\n    environment:\n      MINIO_ROOT_USER: minioadmin\n      MINIO_ROOT_PASSWORD: change-me-strong\n    volumes:\n      - minio_data:/data\nvolumes:\n  minio_data:\n"
        }),
        json!({
            "id": "gitea",
            "name": "Gitea Git Server",
            "category": "devops",
            "description": "Self-hosted Git forge with built-in SQLite storage.",
            "yaml": "services:\n  gitea:\n    image: gitea/gitea:1.22-rootless\n    restart: unless-stopped\n    ports:\n      - \"127.0.0.1:3000:3000\"\n      - \"127.0.0.1:2222:2222\"\n    volumes:\n      - gitea_data:/var/lib/gitea\nvolumes:\n  gitea_data:\n"
        }),
    ]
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
