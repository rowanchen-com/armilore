//! Health checks never accept arbitrary targets. The local listener must belong
//! to the selected systemd service before we send the project's HTTP request.
use super::Project;
use crate::host::daemons;
use anyhow::{Context, Result, bail, ensure};
use futures_util::{StreamExt, TryStreamExt, stream};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader},
    net::Ipv4Addr,
    path::{Component, Path},
    time::{Duration, Instant},
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};

#[derive(Serialize)]
pub(crate) struct Health {
    pub host: String,
    pub status: u16,
    pub duration_ms: u128,
    pub checked_at: i64,
}

/// Linux publishes LISTEN entries first. Stop before the active connections,
/// and only retain socket IDs for this one loopback address and port.
fn listeners(port: u16) -> Result<HashSet<String>> {
    let loopback = u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets());
    let address = format!("{loopback:08X}:{port:04X}");
    let mut sockets = HashSet::new();
    for line in BufReader::new(crate::ops::reader::open("/proc/net/tcp")?)
        .lines()
        .skip(1)
    {
        let line = line?;
        let mut fields = line.split_ascii_whitespace();
        let local = fields.nth(1);
        if fields.nth(1) != Some("0A") {
            break;
        }
        if local == Some(address.as_str())
            && let Some(inode) = fields.nth(5)
        {
            sockets.insert(format!("socket:[{inode}]"));
        }
    }
    Ok(sockets)
}

fn owns_listener(port: u16, pid: u32, group: &str) -> Result<()> {
    let mut pending = listeners(port)?;
    ensure!(
        !pending.is_empty(),
        "project is not listening on 127.0.0.1:{port}"
    );
    let mut processes = HashSet::from([pid]);
    if let Some(group) = group.strip_prefix('/')
        && !group.is_empty()
        && Path::new(group)
            .components()
            .all(|p| matches!(p, Component::Normal(_)))
        && let Ok(pids) =
            crate::ops::reader::text(Path::new("/sys/fs/cgroup").join(group).join("cgroup.procs"))
    {
        processes.extend(pids.lines().filter_map(|s| s.parse::<u32>().ok()));
    }
    for process in processes {
        let Ok(entries) = fs::read_dir(format!("/proc/{process}/fd")) else {
            continue;
        };
        for entry in entries {
            if let Ok(target) = fs::read_link(entry?.path())
                && let Some(socket) = target.to_str()
            {
                pending.remove(socket);
                if pending.is_empty() {
                    return Ok(());
                }
            }
        }
    }
    bail!("port {port} is not owned exclusively by the project service")
}

async fn service_status(name: &str) -> Result<daemons::status::Status> {
    let unit = daemons::unit(&daemons::valid_daemon_name(name)?);
    daemons::status::inspect(std::slice::from_ref(&unit))
        .await
        .remove(&unit)
        .context("project service not found")
}

pub(crate) async fn probe(name: &str, project: &Project) -> Result<Health> {
    check_endpoint(project, service_status(name).await?).await
}

pub(crate) async fn check_endpoint(
    project: &Project,
    status: daemons::status::Status,
) -> Result<Health> {
    let port = project.settings.port;
    check_listener(port, status).await?;
    check_host(project, format!("127.0.0.1:{port}"), false).await
}

/// One systemd lookup and one /proc pass for the whole vhost. Bound both
/// fan-out and elapsed time while the publication lock is held.
pub(super) async fn check_hosts(
    name: &str,
    project: &Project,
    hosts: Vec<String>,
    tls: bool,
) -> Result<Vec<Health>> {
    if hosts.is_empty() {
        return Ok(vec![probe(name, project).await?]);
    }
    check_listener(project.settings.port, service_status(name).await?).await?;
    let checks = stream::iter(hosts)
        .map(|host| check_host(project, host, tls))
        .buffered(4)
        .try_collect();
    tokio::time::timeout(Duration::from_secs(6), checks)
        .await
        .context("project domain checks timed out")?
}

async fn check_listener(port: u16, status: daemons::status::Status) -> Result<()> {
    if let Some(error) = &status.error {
        bail!("cannot read project service: {error}");
    }
    ensure!(
        status.running() == Some(true),
        "project service is not active"
    );
    ensure!(
        status.current,
        "project unit changed; reload and check the service"
    );
    let pid = status.pid.context("project process is not running")?;
    let group = status.group;
    tokio::task::spawn_blocking(move || owns_listener(port, pid, &group)).await?
}

async fn check_host(project: &Project, host: String, tls: bool) -> Result<Health> {
    tokio::time::timeout(
        Duration::from_secs(3),
        request_health(
            project.settings.port,
            &host,
            &project.settings.health_path,
            tls,
        ),
    )
    .await
    .with_context(|| format!("{host}: project health check timed out"))?
    .map_err(|error| anyhow::anyhow!("{host}: {error}"))
}

async fn request_health(port: u16, host: &str, path: &str, tls: bool) -> Result<Health> {
    let scheme = if tls { "https" } else { "http" };
    let start = Instant::now();
    let mut stream = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nX-Forwarded-Proto: {scheme}\r\nConnection: close\r\nUser-Agent: Armilore-Health\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await?;
    let mut line = String::new();
    tokio::io::BufReader::new(stream.take(1024))
        .read_line(&mut line)
        .await?;
    let mut fields = line.split_ascii_whitespace();
    ensure!(
        line.ends_with('\n') && matches!(fields.next(), Some("HTTP/1.0" | "HTTP/1.1")),
        "invalid project HTTP response"
    );
    let code = fields.next().context("missing HTTP status")?;
    ensure!(code.len() == 3, "invalid HTTP status");
    let status = code.parse::<u16>()?;
    ensure!(
        (200..300).contains(&status),
        "project health check returned HTTP {status}"
    );
    Ok(Health {
        host: host.to_owned(),
        status,
        duration_ms: start.elapsed().as_millis(),
        checked_at: jiff::Timestamp::now().as_second(),
    })
}

pub(crate) async fn wait_until_ready(name: &str, project: &Project) -> Result<Health> {
    use tokio::time::{Instant, sleep_until, timeout_at};
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut pause = Duration::from_millis(200);
    let mut last = anyhow::anyhow!("project readiness timed out");
    while Instant::now() < deadline {
        match timeout_at(deadline, probe(name, project)).await {
            Ok(Ok(result)) => return Ok(result),
            Ok(Err(error)) => last = error,
            Err(_) => break,
        }
        sleep_until((Instant::now() + pause).min(deadline)).await;
        pause = (pause * 2).min(Duration::from_secs(2));
    }
    Err(last)
}
