//! Pin the Compose container before testing, reading or reloading a configuration.
use super::{PreparedSite, truncate_text};
use crate::sites::nginx::NginxPaths;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

const NGINX_CMD_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone)]
pub(super) struct NginxRuntime {
    pub(super) container_id: String,
    conf: PathBuf,
    #[cfg(test)]
    docker: Option<PathBuf>,
}

pub(super) async fn nginx_runtime(paths: &NginxPaths) -> Result<NginxRuntime, String> {
    if !paths.present() || !paths.conf.is_absolute() {
        return Err(format!(
            "invalid web configuration: {}",
            paths.conf.display()
        ));
    }
    #[cfg(test)]
    if let Ok(docker) = super::TEST_DOCKER.try_with(Clone::clone) {
        return Ok(NginxRuntime {
            container_id: "a".repeat(64),
            conf: paths.conf.clone(),
            docker: Some(docker),
        });
    }
    let live =
        crate::catalog::deployment::container::inspect(&paths.container_name, &paths.instance_name)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("missing web container")?;
    if live.status != "running" {
        return Err("web container is not running".into());
    }
    Ok(NginxRuntime {
        container_id: live.container_id,
        conf: paths.conf.clone(),
        #[cfg(test)]
        docker: None,
    })
}

impl NginxRuntime {
    pub(super) fn exec(&self) -> Command {
        #[cfg(test)]
        let mut command = Command::new(self.docker.as_deref().unwrap_or(Path::new("docker")));
        #[cfg(not(test))]
        let mut command = Command::new("docker");
        command
            .args(["exec", &self.container_id])
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        command
    }

    pub(super) fn command(&self) -> Command {
        let mut command = self.exec();
        command.args(["nginx", "-c"]).arg(&self.conf);
        command
    }
}

pub(super) async fn run_nginx(runtime: &NginxRuntime, test: bool) -> Result<(), String> {
    let mut command = runtime.command();
    if test {
        command.arg("-t");
    } else {
        command.arg("-s").arg("reload");
    }
    let output = match tokio::time::timeout(NGINX_CMD_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => return Err(format!("failed to start nginx: {err}")),
        Err(_) => return Err("nginx command timed out".into()),
    };
    if output.status.success() {
        return Ok(());
    }
    let mut text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !err.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&err);
    }
    if text.is_empty() {
        text = "nginx: no output".into();
    }
    Err(truncate_text(&text, 4000))
}

/// Both web images provide stream support. Return the
/// updated main configuration lazily so the caller can publish it in the same
/// atomic file set as the website and roll it back together on failure.
pub(super) fn stream_context_update(paths: &NginxPaths) -> Result<Option<Vec<u8>>, String> {
    let bytes = crate::catalog::instances::snapshots::read_file(&paths.conf, 4 * 1024 * 1024)
        .map_err(|err| format!("cannot read Nginx configuration: {err}"))?;
    let text = std::str::from_utf8(&bytes)
        .map_err(|err| format!("cannot read Nginx configuration: {err}"))?;
    let include = format!("include {}/*.stream;", paths.enabled.display());
    if text.lines().any(|line| line.trim() == include) {
        return Ok(None);
    }
    if !text.contains("# Managed by Armilore") {
        return Err("TCP/UDP proxy requires an Armilore-managed Nginx main configuration".into());
    }
    if text
        .lines()
        .any(|line| line.trim_start().starts_with("stream "))
    {
        return Err(
            "Nginx already has a stream context; add the Armilore stream include inside it".into(),
        );
    }
    let mut updated = text.trim_end().to_owned();
    updated.push_str("\n\nstream {\n    ");
    updated.push_str(&include);
    updated.push_str("\n}\n");
    Ok(Some(updated.into_bytes()))
}

/// Only retain file names from the effective configuration. Never return or
/// log the expanded text, which may include credentials from other sites.
pub(super) struct EffectiveConfig {
    files: HashSet<PathBuf>,
    pub group: Option<u32>,
}

impl EffectiveConfig {
    pub fn verify(&self, enabled: &Path, available: &Path, expected: bool) -> Result<(), String> {
        if self.files.contains(available) {
            return Err(format!(
                "{} loaded directly. Include sites-enabled only",
                available.display()
            ));
        }
        if self.files.contains(enabled) != expected {
            return Err(if expected {
                format!("Nginx no longer loads {}", enabled.display())
            } else {
                format!("disabled site remains loaded: {}", enabled.display())
            });
        }
        Ok(())
    }
}

pub(super) async fn check_included(
    runtime: &NginxRuntime,
    site: &PreparedSite,
    need_worker: bool,
) -> Result<Option<u32>, String> {
    let dump = effective_config(runtime, need_worker).await?;
    dump.verify(&site.enabled_path, &site.config_path, site.enabled)?;
    Ok(dump.group)
}

pub(super) async fn effective_config(
    runtime: &NginxRuntime,
    need_worker: bool,
) -> Result<EffectiveConfig, String> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut command = runtime.command();
    command
        .arg("-T")
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    let check = async {
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let mut stdout = child.stdout.take().ok_or("nginx output unavailable")?;
        let mut part = [0u8; 16384];
        let mut line = Vec::new();
        let mut worker = super::worker::Group::default();
        let mut files = HashSet::new();
        loop {
            let n = stdout.read(&mut part).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            if need_worker {
                worker.observe(&part[..n])?;
            }
            for &byte in &part[..n] {
                if byte == b'\n' {
                    if let Some(raw) = line.strip_prefix(b"# configuration file ")
                        && let Some(raw) = raw.strip_suffix(b":")
                        && let Ok(name) = std::str::from_utf8(raw)
                        && Path::new(name).is_absolute()
                    {
                        files.insert(PathBuf::from(name));
                    }
                    line.clear();
                } else if line.len() < 8192 {
                    line.push(byte);
                }
            }
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            // The ordinary syntax check reports location and reason without dumping other vhosts.
            run_nginx(runtime, true).await?;
            return Err("cannot verify Nginx includes".to_owned());
        }
        let group = if need_worker {
            Some(worker.resolve(runtime).await?)
        } else {
            None
        };
        Ok(EffectiveConfig { files, group })
    };
    tokio::time::timeout(NGINX_CMD_TIMEOUT, check)
        .await
        .map_err(|_| "nginx include check timed out".to_string())?
}
