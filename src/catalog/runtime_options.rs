//! Runtime service overrides are data, never shell arguments or arbitrary YAML.
use super::{ContainerAdvancedConfig, instances::snapshots};
use crate::{docker, files::Staging, state::AppState};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write,
    fs::OpenOptions,
    io::{ErrorKind, Write as _},
    net::IpAddr,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};

fn overlap(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

const PROTECTED: &[&str] = &[
    "/etc", "/proc", "/sys", "/root", "/dev", "/run", "/var/lib", "/var/run", "/boot", "/bin",
    "/sbin", "/lib", "/lib64", "/usr", "/tmp",
];

fn allowed_path(path: &Path, state: &AppState, sites: &Path) -> bool {
    let Some(raw) = path.to_str() else {
        return false;
    };
    path.is_absolute()
        && raw.len() <= 1024
        && !raw.contains(char::is_control)
        && !raw[1..].split('/').any(|p| matches!(p, "." | ".." | ""))
        && !PROTECTED.iter().any(|p| overlap(path, Path::new(p)))
        && !overlap(path, &state.layout.root)
        && !overlap(path, sites)
}

fn validate_source(path: &Path, managed: bool) -> Result<()> {
    // Anchor each lookup to the verified parent. Never follow a symlink, including
    // when Compose will create the final instance volume on first deployment.
    let open = |p: &Path| {
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_PATH | libc::O_NOFOLLOW)
            .open(p)
    };
    let mut parent = open(Path::new("/"))?;
    let mut parts = path.strip_prefix("/")?.iter().peekable();
    while let Some(part) = parts.next() {
        let next = PathBuf::from(format!("/proc/self/fd/{}", parent.as_raw_fd())).join(part);
        match open(&next) {
            Ok(file) => {
                let meta = file.metadata()?;
                ensure!(
                    meta.is_dir() || (!managed && parts.peek().is_none() && meta.is_file()),
                    "mount must be a regular file or directory without symlinks"
                );
                parent = file;
            }
            Err(e) if managed && e.kind() == ErrorKind::NotFound => break,
            Err(e) => return Err(e).context("invalid mount source"),
        }
    }
    Ok(())
}

impl ContainerAdvancedConfig {
    pub(crate) fn runtime_overlay(
        &self,
        state: &AppState,
        capabilities: &[String],
        instance: &str,
        params: &BTreeMap<String, String>,
    ) -> Result<Option<String>> {
        if self.extra_ports.is_empty()
            && self.mounts.is_empty()
            && self.environment.is_empty()
            && self.extra_hosts.is_empty()
        {
            return Ok(None);
        }
        let fastcgi = capabilities.iter().any(|c| c == "runtime.fastcgi");
        ensure!(
            capabilities
                .iter()
                .any(|c| c.starts_with("runtime.") && c != "runtime.extensions")
                && (!fastcgi || params.contains_key("fpm_port")),
            "additional mappings require a compatible runtime recipe"
        );
        ensure!(
            docker::valid_name(instance)
                && self.extra_ports.len() <= 64
                && self.mounts.len() <= 64
                && self.extra_hosts.len() <= 32768
                && self.extra_hosts.lines().count() <= 64,
            "invalid runtime mapping limits"
        );
        let mut overlay = String::new();
        let mut entry = |key: &str, value: serde_json::Value| -> Result<()> {
            writeln!(
                overlay,
                "    {key}: {}",
                serde_json::to_string(&value)?
                    .replace('$', "$$")
                    .replace('\u{2028}', "\\u2028")
                    .replace('\u{2029}', "\\u2029")
            )?;
            Ok(())
        };

        if !self.extra_ports.is_empty() {
            let bind = match (self.allow_port, self.specify_ip.trim()) {
                (false, _) => "127.0.0.1",
                (true, "") => "0.0.0.0",
                (true, ip) => ip,
            }
            .parse::<IpAddr>()?;
            let mut used = HashSet::new();
            for (key, value) in params {
                if (key == "port" || key.ends_with("_port"))
                    && let Ok(port) = value.parse::<u16>()
                {
                    used.insert((port, "tcp"));
                }
            }
            let mut ports = vec![];
            for row in &self.extra_ports {
                ensure!(
                    matches!(row.protocol.as_str(), "tcp" | "udp")
                        && row.host != 0
                        && row.target != 0
                        && !(fastcgi && row.target == 9000 && row.protocol == "tcp")
                        && used.insert((row.host, row.protocol.as_str())),
                    "invalid, reserved or duplicate port mapping"
                );
                ports.push(json!({"target":row.target,"published":row.host.to_string(),"protocol":row.protocol,"host_ip":bind}));
            }
            entry("ports", json!(ports))?;
        }

        if !self.mounts.is_empty() {
            let sites = super::web::shared_site_dir(state)?;
            let mut protected: Vec<_> = PROTECTED.iter().map(PathBuf::from).collect();
            protected.extend([state.layout.root.clone(), sites.clone()]);
            let mut targets: Vec<&Path> = vec![];
            let mut volumes = vec![];
            for row in &self.mounts {
                let target = Path::new(&row.target);
                ensure!(
                    allowed_path(target, state, &sites)
                        && !targets.iter().any(|p| overlap(target, p)),
                    "invalid or overlapping mount target"
                );
                targets.push(target);
                let managed = docker::valid_name(&row.source);
                let source = if managed {
                    state
                        .layout
                        .docker_dir
                        .join("apps")
                        .join(instance)
                        .join("volumes")
                        .join(&row.source)
                } else {
                    let source = Path::new(&row.source);
                    ensure!(
                        allowed_path(source, state, &sites),
                        "mount source must be a volume name or a non-system absolute path"
                    );
                    source.to_owned()
                };
                validate_source(&source, managed)?;
                if !managed {
                    crate::ops::mounts::verify(&source, true, &protected)?;
                }
                volumes.push(json!({"type":"bind","source":source,"target":target,"read_only":row.read_only,"bind":{"create_host_path":managed}}));
            }
            entry("volumes", json!(volumes))?;
        }

        docker::validate_environment(&self.environment)?;
        let mut env = BTreeMap::new();
        for line in self.environment.lines().filter(|s| !s.is_empty()) {
            let (key, value) = line.split_once('=').context("expected KEY=value")?;
            ensure!(
                !matches!(
                    key,
                    "PHPRC"
                        | "PHP_INI_SCAN_DIR"
                        | "PATH"
                        | "BASH_ENV"
                        | "ENV"
                        | "SHELLOPTS"
                        | "IFS"
                ) && !key.starts_with("LD_")
                    && !key.starts_with("ARMILORE_")
                    && !value.contains(char::is_control),
                "reserved environment name or invalid value"
            );
            env.insert(key, value);
        }
        if !env.is_empty() {
            entry("environment", json!(env))?;
        }
        let mut hosts = BTreeMap::new();
        for line in self.extra_hosts.lines().filter(|s| !s.is_empty()) {
            let (name, addr) = line.split_once('=').context("expected hostname=address")?;
            let name = name.trim().to_ascii_lowercase();
            let addr = match addr.trim() {
                "host-gateway" => "host-gateway".to_string(),
                ip => ip.parse::<IpAddr>()?.to_string(),
            };
            ensure!(
                docker::valid_hostname(&name) && hosts.insert(name, addr).is_none(),
                "invalid or duplicate host alias"
            );
        }
        if !hosts.is_empty() {
            entry("extra_hosts", json!(hosts))?;
        }
        ensure!(overlay.len() <= 512 * 1024, "runtime mappings too large");
        Ok((!overlay.is_empty()).then_some(overlay))
    }
}

pub(super) fn stage(
    state: &AppState,
    dir: &Path,
    overlay: &str,
    env: &mut BTreeMap<String, String>,
) -> Result<Staging> {
    let script = dir
        .parent()
        .context("missing recipe directory")?
        .join("shared/scripts/container.sh");
    let bytes = snapshots::read_file(&script, 512 * 1024)?;
    ensure!(
        String::from_utf8_lossy(&bytes).contains("ARMILORE_MAPPINGS_FILE"),
        "refresh the installed recipe before adding mappings"
    );
    let stage = Staging::new(state.layout.tmp_dir())?;
    let path = stage.path().join("mappings.yml");
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)?
        .write_all(overlay.as_bytes())?;
    env.insert(
        "ARMILORE_MAPPINGS_FILE".into(),
        path.to_string_lossy().into_owned(),
    );
    Ok(stage)
}
