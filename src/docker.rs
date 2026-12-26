//! Docker CLI adapter. Only fixed subcommands with separate arguments are accepted.
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
};

mod compose;
pub mod daemon;

async fn drain(
    mut stream: impl AsyncRead + Unpin,
    limit: usize,
) -> std::io::Result<(String, bool)> {
    let mut data = Vec::new();
    let mut chunk = [0; 8192];
    let mut truncated = false;
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let keep = (limit - data.len()).min(n);
        data.extend_from_slice(&chunk[..keep]);
        truncated |= keep < n;
    }
    Ok((String::from_utf8_lossy(&data).into_owned(), truncated))
}

async fn run(args: &[&str], seconds: u64, limit: usize) -> Result<String> {
    run_input(args, seconds, limit, "").await
}

async fn run_input(args: &[&str], seconds: u64, limit: usize, env_file: &str) -> Result<String> {
    let mut cmd = Command::new("docker");
    cmd.args(args)
        .kill_on_drop(true)
        .stdin(if env_file.is_empty() {
            Stdio::null()
        } else {
            Stdio::piped()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Project interpolation must not pick up panel environment settings.
    if args.first() == Some(&"compose") {
        cmd.env_clear();
        for key in [
            "PATH",
            "HOME",
            "LANG",
            "DOCKER_CONFIG",
            "DOCKER_HOST",
            "DOCKER_CONTEXT",
            "DOCKER_TLS_VERIFY",
            "DOCKER_CERT_PATH",
            "SystemRoot",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
    }
    #[cfg(target_os = "linux")]
    cmd.process_group(0);
    let mut child = cmd.spawn().context("cannot start Docker CLI")?;
    let mut stop = crate::task_recovery::DOCKER_TASK
        .try_with(|id| crate::task_recovery::Control::register(*id))
        .ok();
    let stdout = child.stdout.take().context("Docker stdout unavailable")?;
    let stderr = child.stderr.take().context("Docker stderr unavailable")?;
    let stdin = child.stdin.take();
    let result = tokio::select! {
        biased;
        outcome=tokio::time::timeout(Duration::from_secs(seconds), async {
            tokio::try_join!(
                child.wait(),
                drain(stdout, limit),
                drain(stderr, limit.min(256 * 1024)),
                async move {
                    if let Some(mut input) = stdin {
                        input.write_all(env_file.as_bytes()).await?;
                    }
                    Ok::<(), std::io::Error>(())
                }
            )
        })=>Some(outcome),
        _=async{
            match stop.as_mut(){
                Some(control)=>control.requested().await,
                None=>std::future::pending::<()>().await,
            }
        }=>None,
    };
    drop(stop);
    let (status, (out, cut), (err, err_cut), ()) = match result {
        Some(Ok(Ok(out))) => out,
        other => {
            let stopped = crate::task_recovery::stop_owned(&mut child).await;
            match other {
                None => {
                    stopped?;
                    return Err(crate::task_recovery::Cancelled.into());
                }
                Some(Ok(Err(e))) => return Err(e.into()),
                _ => bail!("Docker timeout; refresh the resource before retrying"),
            }
        }
    };
    if !status.success() {
        ensure!(
            env_file.is_empty(),
            "docker run failed ({status}); check image, ports, environment and container name"
        );
        bail!(
            "Docker {status}: {}",
            if err.trim().is_empty() {
                out.trim()
            } else {
                err.trim()
            }
        );
    }
    if args.first() == Some(&"logs") {
        // Docker logs splits stdout and stderr. Merge by the CLI timestamp.
        let mut lines: Vec<_> = out.lines().chain(err.lines()).collect();
        lines.sort_by(|a, b| {
            a.split_whitespace()
                .next()
                .cmp(&b.split_whitespace().next())
        });
        let mut text = lines.join("\n");
        if cut || err_cut {
            text.push_str("\n[truncated]");
        }
        return Ok(text);
    }
    if args.first() == Some(&"compose") && args.contains(&"logs") {
        let mut text = out;
        if !err.trim().is_empty() {
            text.push('\n');
            text.push_str(&err);
        }
        if cut || err_cut {
            text.push_str("\n[truncated]");
        }
        return Ok(text);
    }
    if seconds <= 30 {
        ensure!(!cut, "Docker response too large");
    }
    Ok(out.trim().to_owned())
}

fn rows(s: &str) -> Result<Vec<Value>> {
    if s.starts_with('[') {
        return Ok(serde_json::from_str(s)?);
    }
    s.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| Ok(serde_json::from_str(l)?))
        .collect()
}

pub(crate) fn valid_name(s: &str) -> bool {
    (1..=255).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn image(s: &str) -> bool {
    (1..=512).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/:@".contains(&b))
}

pub async fn list(kind: &str, base: &Path) -> Result<Vec<Value>> {
    let fmt = "{{json .}}";
    let args: &[&str] = match kind {
        "containers" => &["ps", "-a", "--no-trunc", "--format", fmt],
        "images" => &["image", "ls", "--no-trunc", "--format", fmt],
        "networks" => &["network", "ls", "--no-trunc", "--format", fmt],
        "volumes" => &["volume", "ls", "--format", fmt],
        "compose" => return compose::projects(base).await,
        _ => bail!("unknown resource"),
    };
    let mut items = rows(&run(args, 20, 8 * 1024 * 1024).await?)?;
    for item in &mut items {
        if let Some(map) = item.as_object_mut() {
            // Docker ps --no-trunc also includes full commands and labels.
            map.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "ID" | "Names"
                        | "Name"
                        | "Image"
                        | "Ports"
                        | "State"
                        | "Status"
                        | "Networks"
                        | "Repository"
                        | "Tag"
                        | "Size"
                        | "CreatedAt"
                        | "Driver"
                        | "Scope"
                        | "Mountpoint"
                        | "RunningFor"
                )
            });
        }
    }
    Ok(items)
}

pub async fn detail(kind: &str, target: &str, base: &Path, tail: u16) -> Result<Value> {
    ensure!(valid_name(target), "invalid resource name");
    if kind == "compose" {
        return compose::read(base, target).await;
    }
    if kind == "compose_logs" {
        return compose::logs(base, target, tail).await;
    }
    if kind == "logs" {
        let n = tail.clamp(1, 2000).to_string();
        let text = run(
            &["logs", "--timestamps", "--tail", &n, target],
            15,
            512 * 1024,
        )
        .await?;
        return Ok(json!({"text":text}));
    }
    let args: &[&str] = match kind {
        "stats" => &["stats", "--no-stream", "--format", "{{json .}}", target],
        "inspect" => &["container", "inspect", target],
        "network" => &["network", "inspect", target],
        "volume" => &["volume", "inspect", target],
        _ => bail!("unknown detail"),
    };
    let mut list = rows(&run(args, 20, 4 * 1024 * 1024).await?)?;
    let item = list.pop().context("Docker returned no result")?;
    Ok(match kind {
        "inspect" => json!({
            "ID":item["Id"],"Name":item["Name"],"Created":item["Created"],"Image":item["Config"]["Image"],
            "State":item["State"]["Status"],"StartedAt":item["State"]["StartedAt"],"ExitCode":item["State"]["ExitCode"],
            "Health":item["State"]["Health"]["Status"],"RestartCount":item["RestartCount"],
            "RestartPolicy":item["HostConfig"]["RestartPolicy"],"CPUs":item["HostConfig"]["NanoCpus"].as_f64().unwrap_or_default()/1e9,
            "MemoryMiB":item["HostConfig"]["Memory"].as_u64().unwrap_or_default()/1048576,
            "Ports":item["NetworkSettings"]["Ports"],"Networks":item["NetworkSettings"]["Networks"],"Mounts":item["Mounts"]
        }),
        "network" => {
            json!({"Name":item["Name"],"Driver":item["Driver"],"IPAM":item["IPAM"]["Config"],"Containers":item["Containers"]})
        }
        "volume" => {
            json!({"Name":item["Name"],"Driver":item["Driver"],"Mountpoint":item["Mountpoint"],"CreatedAt":item["CreatedAt"]})
        }
        _ => item,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PortMapping {
    host: u16,
    container: u16,
    protocol: String,
    public: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Action {
    pub action: String,
    pub target: String,
    value: String,
    network: String,
    restart: String,
    cpus: Option<f64>,
    memory: Option<u32>,
    ports: Vec<PortMapping>,
    environment: String,
    volume: String,
    mount: String,
    pub(crate) yaml: String,
    revision: String,
    confirm: String,
}

impl Action {
    fn limits(&self, args: &mut Vec<String>) -> Result<()> {
        if !self.restart.is_empty() {
            ensure!(
                matches!(
                    self.restart.as_str(),
                    "no" | "always" | "unless-stopped" | "on-failure"
                ),
                "invalid restart policy"
            );
            args.extend(["--restart".into(), self.restart.clone()]);
        }
        if let Some(n) = self.cpus {
            ensure!((0.01..=4096.0).contains(&n), "invalid CPU limit");
            args.extend(["--cpus".into(), n.to_string()]);
        }
        if let Some(n) = self.memory {
            ensure!((6..=16777216).contains(&n), "invalid memory limit");
            args.extend(["--memory".into(), format!("{n}m")]);
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<Vec<String>> {
        let t = self.target.as_str();
        let v = self.value.as_str();
        let a = self.action.as_str();
        if matches!(
            a,
            "image.prune" | "container.prune" | "volume.prune" | "network.prune"
        ) {
            ensure!(self.confirm == a, "confirm exact prune action name");
            return Ok(match a {
                "image.prune" => vec!["image".into(), "prune".into(), "-f".into()],
                "container.prune" => vec!["container".into(), "prune".into(), "-f".into()],
                "volume.prune" => vec!["volume".into(), "prune".into(), "-f".into()],
                _ => vec!["network".into(), "prune".into(), "-f".into()],
            });
        }
        if a.starts_with("image.") {
            ensure!(image(t), "invalid image reference");
        } else {
            ensure!(valid_name(t), "invalid Docker name or ID");
        }
        if a.ends_with(".remove") || a == "compose.down" {
            ensure!(self.confirm == t, "confirm the exact target before removal");
        }
        let fixed: &[&str] = match a {
            "start" | "stop" | "restart" | "pause" | "unpause" => &["container", a, t],
            "container.remove" => &["container", "rm", t],
            "rename" => {
                ensure!(valid_name(v), "invalid name");
                &["rename", t, v]
            }
            "image.pull" => &["pull", t],
            "image.tag" => {
                ensure!(image(v), "invalid image tag");
                &["tag", t, v]
            }
            "image.remove" => &["image", "rm", t],
            "volume.create" => &["volume", "create", t],
            "volume.remove" => &["volume", "rm", t],
            "network.create" => &["network", "create", "--driver", "bridge", t],
            "network.remove" => {
                ensure!(!matches!(t, "bridge" | "none" | "host"), "built-in network");
                &["network", "rm", t]
            }
            "network.connect" | "network.disconnect" => {
                ensure!(valid_name(v), "invalid container");
                &[
                    "network",
                    if a == "network.connect" {
                        "connect"
                    } else {
                        "disconnect"
                    },
                    t,
                    v,
                ]
            }
            "update" => {
                let mut args = vec!["update".into()];
                self.limits(&mut args)?;
                ensure!(args.len() > 1, "no resource changes");
                args.push(t.into());
                return Ok(args);
            }
            "container.create" => {
                ensure!(image(v), "invalid image");
                let mut args = vec!["run".into(), "-d".into(), "--name".into(), t.into()];
                self.limits(&mut args)?;
                if !self.network.is_empty() {
                    ensure!(
                        valid_name(&self.network) && self.network != "host",
                        "invalid network"
                    );
                    args.extend(["--network".into(), self.network.clone()]);
                }
                ensure!(self.ports.len() <= 64, "too many port mappings");
                let mut bindings = std::collections::HashSet::new();
                for port in &self.ports {
                    ensure!(
                        port.host != 0
                            && port.container != 0
                            && matches!(port.protocol.as_str(), "tcp" | "udp"),
                        "invalid port or protocol"
                    );
                    ensure!(
                        bindings.insert((port.host, &port.protocol)),
                        "duplicate host port"
                    );
                    let ip = if port.public { "0.0.0.0" } else { "127.0.0.1" };
                    args.extend([
                        "--publish".into(),
                        format!("{ip}:{}:{}/{}", port.host, port.container, port.protocol),
                    ]);
                }
                if !self.environment.is_empty() {
                    ensure!(
                        self.environment.len() <= 32 * 1024 && !self.environment.contains('\0'),
                        "invalid environment"
                    );
                    let mut names = std::collections::HashSet::new();
                    for line in self.environment.lines().filter(|l| !l.is_empty()) {
                        let (key, _) = line.split_once('=').context("expected KEY=value")?;
                        ensure!(
                            !key.is_empty()
                                && key.bytes().enumerate().all(|(i, c)| c == b'_'
                                    || c.is_ascii_alphabetic()
                                    || (i > 0 && c.is_ascii_digit())),
                            "invalid environment variable name"
                        );
                        ensure!(names.insert(key), "duplicate environment variable");
                    }
                    // Feed Docker directly, keeping values out of process arguments and disk.
                    args.extend(["--env-file".into(), "/dev/stdin".into()]);
                }
                if !self.volume.is_empty() || !self.mount.is_empty() {
                    ensure!(
                        valid_name(&self.volume)
                            && self.mount.starts_with('/')
                            && self.mount.len() > 1
                            && self.mount[1..].split('/').all(valid_name),
                        "invalid volume or absolute container path"
                    );
                    args.extend([
                        "--mount".into(),
                        format!("type=volume,src={},dst={}", self.volume, self.mount),
                    ]);
                }
                args.push(v.into());
                return Ok(args);
            }
            "compose.save" | "compose.up" | "compose.down" | "compose.stop" | "compose.restart"
            | "compose.pull" | "compose.remove" => {
                compose::validate(self)?;
                return Ok(Vec::new());
            }
            _ => bail!("unsupported Docker operation"),
        };
        Ok(fixed.iter().map(|s| s.to_string()).collect())
    }

    pub async fn execute(&self, base: &Path, args: &[String]) -> Result<String> {
        if self.action.starts_with("compose.") {
            return compose::execute(base, self).await;
        }
        let args: Vec<_> = args.iter().map(String::as_str).collect();
        if self.action == "container.create" {
            run_input(&args, 900, 32 * 1024, &self.environment).await
        } else {
            run(&args, 900, 32 * 1024).await
        }
    }
}
