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
pub use compose::app_logs;
pub(crate) use compose::project_name;
pub mod daemon;
pub mod registry;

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
    execute_cli(Command::new("docker"), args, seconds, limit, env_file).await
}

async fn execute_cli(
    mut cmd: Command,
    args: &[&str],
    seconds: u64,
    limit: usize,
    env_file: &str,
) -> Result<String> {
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
    if kind == "image" {
        ensure!(image(target), "invalid image reference");
        let mut list = rows(&run(&["image", "inspect", target], 20, 4 * 1024 * 1024).await?)?;
        let item = list.pop().context("image not found")?;
        return Ok(
            json!({"ID":item["Id"],"Tags":item["RepoTags"],"Digests":item["RepoDigests"],
           "Created":item["Created"],"Architecture":item["Architecture"],"OS":item["Os"],
           "Size":item["Size"],"Ports":item["Config"]["ExposedPorts"],"Volumes":item["Config"]["Volumes"]}),
        );
    }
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VolumeMount {
    volume: String,
    mount: String,
    #[serde(default)]
    readonly: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct NetworkOptions {
    driver: String,
    parent: String,
    internal: bool,
    ipv6: bool,
    subnet: String,
    gateway: String,
    subnet6: String,
    gateway6: String,
}

impl NetworkOptions {
    fn create(&self, name: &str) -> Result<Vec<String>> {
        use std::net::IpAddr;
        let driver = match self.driver.as_str() {
            "" => "bridge",
            d @ ("bridge" | "overlay" | "macvlan" | "ipvlan") => d,
            _ => bail!("unsupported network driver"),
        };
        let mut args = vec![
            "network".into(),
            "create".into(),
            "--driver".into(),
            driver.into(),
        ];
        if matches!(driver, "macvlan" | "ipvlan") {
            ensure!(
                valid_name(&self.parent) && self.parent.len() <= 15,
                "invalid parent interface"
            );
            args.extend(["--opt".into(), format!("parent={}", self.parent)]);
        }
        if driver == "overlay" {
            args.push("--attachable".into());
        }
        if self.internal {
            args.push("--internal".into());
        }
        if self.ipv6 {
            args.push("--ipv6".into());
        }
        for (subnet, gateway, v6) in [
            (&self.subnet, &self.gateway, false),
            (&self.subnet6, &self.gateway6, true),
        ] {
            if subnet.is_empty() && gateway.is_empty() {
                continue;
            }
            ensure!(!v6 || self.ipv6, "enable IPv6 for IPv6 addressing");
            let (network, prefix) = subnet
                .split_once('/')
                .context("subnet must be in CIDR notation")?;
            let network = network.parse::<IpAddr>()?;
            let bits = prefix.parse::<u8>()?;
            ensure!(
                network.is_ipv6() == v6 && bits <= if v6 { 128 } else { 32 },
                "invalid subnet"
            );
            args.extend(["--subnet".into(), format!("{network}/{bits}")]);
            if !gateway.is_empty() {
                let address = gateway.parse::<IpAddr>()?;
                ensure!(address.is_ipv6() == v6, "wrong gateway address family");
                args.extend(["--gateway".into(), address.to_string()]);
            }
        }
        args.push(name.to_owned());
        Ok(args)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Action {
    pub action: String,
    pub target: String,
    value: String,
    network: String,
    network_options: NetworkOptions,
    restart: String,
    cpus: Option<f64>,
    memory: Option<u32>,
    ports: Vec<PortMapping>,
    environment: String,
    volume: String,
    mount: String,
    mounts: Vec<VolumeMount>,
    targets: Vec<String>,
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
        if matches!(a, "batch.start" | "batch.stop" | "batch.restart") {
            ensure!(
                t == "containers" && self.confirm == a && (1..=100).contains(&self.targets.len()),
                "invalid batch"
            );
            let mut ids = std::collections::HashSet::new();
            ensure!(
                self.targets.iter().all(|id| id.len() == 64
                    && id.bytes().all(|b| b.is_ascii_hexdigit())
                    && ids.insert(id)),
                "invalid or duplicate container ID"
            );
            return Ok(Vec::new());
        }
        if a == "docker.setup" {
            ensure!(t == "docker" && self.confirm == t, "confirm Docker setup");
            return Ok(Vec::new());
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
            "image.push" => {
                ensure!(
                    self.confirm == t && t.contains('/') && !t.contains('@'),
                    "confirm the destination image tag"
                );
                &["push", t]
            }
            "image.tag" => {
                ensure!(image(v), "invalid image tag");
                &["tag", t, v]
            }
            "image.remove" => &["image", "rm", t],
            "volume.create" => &["volume", "create", t],
            "volume.remove" => &["volume", "rm", t],
            "network.create" => return self.network_options.create(t),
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
                let mut mounts = self
                    .mounts
                    .iter()
                    .map(|m| (m.volume.as_str(), m.mount.as_str(), m.readonly))
                    .collect::<Vec<_>>();
                if !self.volume.is_empty() || !self.mount.is_empty() {
                    mounts.push((&self.volume, &self.mount, false));
                }
                ensure!(mounts.len() <= 64, "too many volume mounts");
                let mut destinations = std::collections::HashSet::new();
                for (volume, mount, readonly) in mounts {
                    ensure!(
                        valid_name(volume)
                            && mount.starts_with('/')
                            && mount.len() > 1
                            && mount[1..].split('/').all(valid_name)
                            && destinations.insert(mount),
                        "invalid volume or duplicate mount destination"
                    );
                    let mode = if readonly { ",readonly" } else { "" };
                    args.extend([
                        "--mount".into(),
                        format!("type=volume,src={volume},dst={mount}{mode}"),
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
        if let Some(op) = self.action.strip_prefix("batch.") {
            let mut report = String::new();
            let mut failed = false;
            for id in &self.targets {
                match run(&["container", op, id], 90, 4096).await {
                    Ok(_) => report.push_str(&format!("{} OK\n", &id[..12])),
                    Err(e) if e.is::<crate::task_recovery::Cancelled>() => return Err(e),
                    Err(e) => {
                        failed = true;
                        report.push_str(&format!("{} {e}\n", &id[..12]));
                    }
                }
            }
            ensure!(!failed, "{report}");
            return Ok(report);
        }
        if self.action == "docker.setup" {
            // Run only the built-in installer branch. No downloaded scripts or caller-supplied shell arguments.
            let script = include_str!("../install.sh").replace("\r\n", "\n");
            return execute_cli(
                Command::new("bash"),
                &["-c", &script, "armilore", "--docker-only"],
                1200,
                128 * 1024,
                "",
            )
            .await;
        }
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
