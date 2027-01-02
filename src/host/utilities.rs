//! Bounded host observations. No user-provided executable or argument strings.
use super::{run_host, run_host_timeout};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{fs, io::Read, os::unix::fs::OpenOptionsExt, path::Path, time::Duration};
use tokio::process::Command;

pub(crate) async fn sockets() -> Result<Value> {
    let (output, truncated) = crate::ops::capture_output(
        Command::new("ss").args(["-H", "-n", "-a", "-t", "-u", "-p"]),
        6,
        4 * 1024 * 1024,
    )
    .await?;
    let mut records = Vec::new();
    for line in String::from_utf8_lossy(&output).lines() {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.len() < 6 {
            continue;
        }
        let names = line.split_once("users:").map_or("", |(_, names)| names);
        let pids = names
            .split("pid=")
            .skip(1)
            .filter_map(|s| s.split(',').next()?.parse::<u32>().ok())
            .take(32)
            .collect::<Vec<_>>();
        records.push(json!({"protocol":fields[0],"state":fields[1],"local":fields[4],"peer":fields[5],"owners":names,"pids":pids}));
    }
    Ok(json!({"records":records,"truncated":truncated}))
}

fn read_proc(dir: &Path, file: &str) -> Result<Vec<String>> {
    let mut raw = Vec::new();
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(dir.join(file))?
        .take(131072)
        .read_to_end(&mut raw)?;
    let mut hidden = false;
    let mut rows = Vec::new();
    for line in raw.split(|&v| v == 0).filter(|s| !s.is_empty()).take(2048) {
        let value = String::from_utf8_lossy(line);
        let name = value.split('=').next().unwrap_or("").to_ascii_lowercase();
        let private = [
            "password",
            "passwd",
            "token",
            "secret",
            "key",
            "credential",
            "auth",
            "cookie",
            "access",
            "session",
            "url",
            "dsn",
        ]
        .iter()
        .any(|k| name.contains(k));
        rows.push(if hidden || value.contains("://") && value.contains('@') {
            "•••".to_string()
        } else if private && value.contains('=') {
            format!("{}=•••", value.split('=').next().unwrap_or(""))
        } else {
            value.to_string()
        });
        hidden = private && !value.contains('=');
    }
    Ok(rows)
}

pub(crate) fn details(pid: u32, started: u64) -> Result<Value> {
    use std::os::fd::AsRawFd;
    ensure!(pid > 0 && pid <= i32::MAX as u32, "invalid PID");
    let proc_dir = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(format!("/proc/{pid}"))?;
    let dir = std::path::PathBuf::from(format!("/proc/self/fd/{}", proc_dir.as_raw_fd()));
    let id = sysinfo::Pid::from_u32(pid);
    let mut sys = sysinfo::System::new()?;
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::Some(&[id]),
        true,
        sysinfo::ProcessRefreshKind::nothing().without_tasks(),
    );
    ensure!(
        sys.process(id).is_some_and(|p| p.start_time() == started),
        "process changed"
    );
    let command = read_proc(&dir, "cmdline")?;
    let env = read_proc(&dir, "environ")?;
    let cwd = fs::read_link(dir.join("cwd"))
        .ok()
        .map(|p| p.to_string_lossy().to_string());
    let files = fs::read_dir(dir.join("fd"))?
        .take(1024)
        .filter_map(|row| {
            let row = row.ok()?;
            let path = fs::read_link(row.path()).ok()?;
            Some(format!(
                "{} · {}",
                row.file_name().to_string_lossy(),
                path.display()
            ))
        })
        .collect::<Vec<_>>();
    Ok(json!({"command":command,"env":env,"cwd":cwd,"files":files}))
}

pub(crate) async fn diagnose(kind: &str, host: &str, port: u16) -> Result<String> {
    ensure!(
        !host.is_empty()
            && host.len() <= 253
            && !host.starts_with('-')
            && host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".:-".contains(&b)),
        "invalid host"
    );
    let addresses = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::lookup_host((host, port)),
    )
    .await??
    .take(12)
    .collect::<Vec<_>>();
    let addr = addresses.first().context("no address")?;
    match kind {
        "dns" => Ok(addresses
            .iter()
            .map(|a| a.ip().to_string())
            .collect::<Vec<_>>()
            .join("\n")),
        "tcp" if port > 0 => {
            let when = std::time::Instant::now();
            let stream = tokio::time::timeout(
                Duration::from_secs(4),
                tokio::net::TcpStream::connect(*addr),
            )
            .await??;
            Ok(format!(
                "{} · {} ms",
                stream.peer_addr()?,
                when.elapsed().as_millis()
            ))
        }
        "ping" => Ok(run_host(
            "ping",
            &["-n", "-c", "3", "-W", "2", &addr.ip().to_string()],
        )
        .await?
        .1),
        _ => bail!("unsupported diagnostic"),
    }
}

pub(crate) async fn cleanup(scope: &str, execute: bool) -> Result<String> {
    let (tool, args): (&str, &[&str]) = match (scope, execute) {
        ("packages", false) => (
            "du",
            &[
                "-sh",
                "/var/cache/apt/archives",
                "/var/cache/dnf",
                "/var/cache/yum",
            ],
        ),
        ("packages", true) if Path::new("/usr/bin/apt-get").exists() => ("apt-get", &["clean"]),
        ("packages", true) if Path::new("/usr/bin/dnf").exists() => ("dnf", &["clean", "packages"]),
        ("packages", true) => ("yum", &["clean", "packages"]),
        ("journal", false) => ("journalctl", &["--disk-usage"]),
        ("journal", true) => ("journalctl", &["--vacuum-time=14d"]),
        ("temp", false) => ("du", &["-shx", "/tmp", "/var/tmp"]),
        ("temp", true) => ("systemd-tmpfiles", &["--clean"]),
        ("docker", false) => ("docker", &["system", "df"]),
        ("docker", true) => (
            "docker",
            &["builder", "prune", "--force", "--filter", "until=168h"],
        ),
        _ => bail!("unknown cleanup category"),
    };
    let (ok, text) = run_host_timeout(tool, args, 90).await?;
    ensure!(ok || !execute, "{tool}: {text}");
    Ok(text)
}
