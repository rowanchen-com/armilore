//! Build fixed Docker arguments from form fields. Never split command strings in a host shell.
use super::{Action, image, valid_name};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;

mod access;
mod overrides;
mod runtime;
pub(crate) use runtime::hostname;
pub(super) const ULIMITS: &[&str] = &[
    "nofile",
    "nproc",
    "memlock",
    "stack",
    "core",
    "cpu",
    "data",
    "fsize",
    "locks",
    "msgqueue",
    "nice",
    "rss",
    "rtprio",
    "rttime",
    "sigpending",
];

pub(super) fn valid_env_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .enumerate()
            .all(|(i, c)| c == b'_' || c.is_ascii_alphabetic() || (i > 0 && c.is_ascii_digit()))
}

pub(crate) fn validate_environment(text: &str) -> Result<()> {
    ensure!(
        text.len() <= 32 * 1024 && !text.contains('\0'),
        "invalid environment"
    );
    let mut names = std::collections::HashSet::new();
    for (i, line) in text.lines().enumerate() {
        if line.is_empty() {
            continue;
        }
        let number = i + 1;
        let (key, _) = line
            .split_once('=')
            .with_context(|| format!("expected KEY=value on environment line {number}"))?;
        ensure!(
            valid_env_key(key),
            "invalid environment variable name on line {number}"
        );
        ensure!(
            names.insert(key),
            "duplicate environment variable on line {number}"
        );
    }
    Ok(())
}

impl Action {
    pub(super) fn limits(&self, args: &mut Vec<String>) -> Result<()> {
        ensure!(
            self.restart_retries.is_none() || self.restart == "on-failure",
            "retries require the on-failure restart policy"
        );
        if self.action == "container.create" && self.options.auto_remove {
            ensure!(
                matches!(self.restart.as_str(), "" | "no"),
                "auto-remove cannot use a restart policy"
            );
            args.push("--rm".into());
        } else if !self.restart.is_empty() {
            ensure!(
                matches!(
                    self.restart.as_str(),
                    "no" | "always" | "unless-stopped" | "on-failure"
                ),
                "invalid restart policy"
            );
            let policy = match self.restart_retries {
                Some(n) if n > 0 => format!("on-failure:{n}"),
                _ => self.restart.clone(),
            };
            args.extend(["--restart".into(), policy]);
        }
        if let Some(n) = self.cpus {
            ensure!((0.01..=4096.0).contains(&n), "invalid CPU limit");
            args.extend(["--cpus".into(), n.to_string()]);
        }
        if let Some(n) = self.memory {
            ensure!((6..=16777216).contains(&n), "invalid memory limit");
            args.extend(["--memory".into(), format!("{n}m")]);
        }
        if let Some(n) = self.pids {
            ensure!((1..=4_194_304).contains(&n), "invalid process limit");
            args.extend(["--pids-limit".into(), n.to_string()]);
        }
        if let Some(n) = self.cpu_shares {
            ensure!((2..=262144).contains(&n), "invalid CPU shares");
            args.extend(["--cpu-shares".into(), n.to_string()]);
        }
        if let Some(n) = self.memory_reservation {
            ensure!(
                (6..=self.memory.unwrap_or(16777216)).contains(&n),
                "invalid memory reservation or reservation exceeds limit"
            );
            args.extend(["--memory-reservation".into(), format!("{n}m")]);
        }
        Ok(())
    }

    pub(super) fn create_container(&self) -> Result<Vec<String>> {
        let t = self.target.as_str();
        let v = self.value.as_str();
        ensure!(
            t.len() >= 2,
            "container name must have at least two characters"
        );
        if self.options.privileged
            || !self.options.cap_add.is_empty()
            || !self.options.devices.is_empty()
        {
            ensure!(self.confirm == t, "confirm privileged container name");
        }
        ensure!(image(v), "invalid image");
        let mut args = vec!["run".into(), "-d".into(), "--name".into(), t.into()];
        self.append_platform(&mut args)?;
        self.limits(&mut args)?;
        if !self.network.is_empty() {
            ensure!(
                valid_name(&self.network) && self.network != "host",
                "invalid network"
            );
            args.extend(["--network".into(), self.network.clone()]);
        }
        ensure!(
            self.network != "none"
                || (!self.publish_all && self.ports.is_empty() && self.options.dns.is_empty()),
            "ports and DNS require a network"
        );
        self.append_ports(&mut args)?;
        if !self.environment.is_empty() {
            validate_environment(&self.environment)?;
            // Feed Docker directly, keeping values out of process arguments and disk.
            args.extend(["--env-file".into(), "/dev/stdin".into()]);
        }
        self.append_mounts(&mut args)?;
        self.endpoint.append(&mut args, &self.network, true)?;
        self.options.append(&mut args)?;
        args.push(v.into());
        args.extend(self.options.command.iter().cloned());
        Ok(args)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct CreateOptions {
    hostname: String,
    user: String,
    workdir: String,
    entrypoint: String,
    command: Vec<String>,
    labels: Vec<String>,
    dns: Vec<std::net::IpAddr>,
    init: bool,
    read_only: bool,
    tty: bool,
    open_stdin: bool,
    auto_remove: bool,
    no_new_privileges: bool,
    drop_caps: bool,
    privileged: bool,
    cap_add: Vec<String>,
    cap_drop: Vec<String>,
    devices: Vec<String>,
    log_driver: String,
    stop_signal: String,
    stop_timeout: Option<u16>,
    extra_hosts: Vec<String>,
    ulimits: Vec<runtime::Limit>,
    shm: Option<u32>,
    log_size: Option<u32>,
    log_files: Option<u16>,
    health: Option<HealthCheck>,
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
enum HealthCheck {
    Disabled,
    Custom {
        command: String,
        interval: u32,
        timeout: u32,
        start_period: u32,
        retries: u16,
    },
}

fn argument(s: &str) -> bool {
    !s.is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control)
}

impl CreateOptions {
    pub(super) fn append(&self, args: &mut Vec<String>) -> Result<()> {
        self.append_access(args)?;
        if !self.hostname.is_empty() {
            ensure!(runtime::hostname(&self.hostname), "invalid hostname");
            args.extend(["--hostname".into(), self.hostname.clone()]);
        }
        if !self.user.is_empty() {
            ensure!(
                self.user.matches(':').count() <= 1
                    && self.user.split(':').all(|part| !part.is_empty()
                        && !part.starts_with('-')
                        && part.len() <= 128
                        && part
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))),
                "invalid container user or group"
            );
            args.extend(["--user".into(), self.user.clone()]);
        }
        if !self.workdir.is_empty() {
            ensure!(
                argument(&self.workdir) && self.workdir.starts_with('/'),
                "working directory must be an absolute container path"
            );
            args.extend(["--workdir".into(), self.workdir.clone()]);
        }
        if !self.entrypoint.is_empty() {
            ensure!(
                argument(&self.entrypoint) && !self.entrypoint.starts_with('-'),
                "invalid entrypoint"
            );
            args.extend(["--entrypoint".into(), self.entrypoint.clone()]);
        }
        ensure!(
            self.command.len() <= 128
                && self.command.iter().all(|arg| argument(arg))
                && self.command.iter().map(String::len).sum::<usize>() <= 32768,
            "invalid container command"
        );
        self.append_runtime(args)?;
        super::append_pairs(args, "--label", &self.labels)?;
        ensure!(self.dns.len() <= 3, "too many DNS servers");
        for ip in &self.dns {
            args.extend(["--dns".into(), ip.to_string()]);
        }
        for (enabled, flag) in [
            (self.init, "--init"),
            (self.tty, "--tty"),
            (self.open_stdin, "--interactive"),
            (self.read_only, "--read-only"),
        ] {
            if enabled {
                args.push(flag.into());
            }
        }
        if let Some(shm) = self.shm {
            ensure!((1..=16777216).contains(&shm), "invalid shared memory size");
            args.extend(["--shm-size".into(), format!("{shm}m")]);
        }
        let driver = self.log_driver.as_str();
        ensure!(
            matches!(
                driver,
                "" | "json-file" | "local" | "journald" | "none" | "syslog"
            ),
            "unsupported logging driver"
        );
        if !driver.is_empty() || self.log_size.is_some() {
            args.extend([
                "--log-driver".into(),
                if driver.is_empty() {
                    "json-file"
                } else {
                    driver
                }
                .into(),
            ]);
        }
        if let Some(size) = self.log_size {
            ensure!(
                matches!(driver, "" | "json-file" | "local"),
                "selected driver does not support log rotation"
            );
            let count = self.log_files.unwrap_or(3);
            ensure!(
                (1..=1048576).contains(&size) && (1..=1000).contains(&count),
                "invalid log rotation limits"
            );
            args.extend([
                "--log-opt".into(),
                format!("max-size={size}m"),
                "--log-opt".into(),
                format!("max-file={count}"),
            ]);
        } else {
            ensure!(self.log_files.is_none(), "log rotation needs a file size");
        }
        match &self.health {
            None => {}
            Some(HealthCheck::Disabled) => args.push("--no-healthcheck".into()),
            Some(HealthCheck::Custom {
                command,
                interval,
                timeout,
                start_period,
                retries,
            }) => {
                ensure!(
                    argument(command)
                        && !command.trim().is_empty()
                        && (1..=86400).contains(interval)
                        && (1..=86400).contains(timeout)
                        && *start_period <= 86400
                        && (1..=1000).contains(retries),
                    "invalid container health check"
                );
                args.extend([
                    "--health-cmd".into(),
                    command.clone(),
                    "--health-interval".into(),
                    format!("{interval}s"),
                    "--health-timeout".into(),
                    format!("{timeout}s"),
                    "--health-start-period".into(),
                    format!("{start_period}s"),
                    "--health-retries".into(),
                    retries.to_string(),
                ]);
            }
        }
        Ok(())
    }
}
