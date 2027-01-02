//! Docker CLI adapter. Only fixed subcommands with separate arguments are accepted.
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::Value;
use tokio::process::Command;

mod cli;
mod engine;
pub(crate) mod files;
mod storage;
use cli::{execute_cli, run, run_input};
pub(crate) use storage::docker_root;
mod images;
pub(crate) use images::check::jobs as image_checks;
pub(crate) use images::commit::status as commit_status;
pub(crate) use images::{image_paths, load_verified, search_images};

mod batch;
pub(crate) use batch::{batch_results, replacement_batch};
mod compose;
mod container;
pub(crate) use container::{hostname as valid_hostname, validate_environment};
mod inventory;
pub use inventory::{Detail, StatsRequest, detail, list, sample};
pub(crate) use inventory::{container_health, container_tools, protect};
mod logs;
mod mounts;
mod network;
pub(crate) use network::prepare_bridge;
mod ports;
mod prune;
pub(crate) mod replacement;
mod transfer;
pub(crate) use transfer::record_progress;
mod volume;
pub(crate) use compose::{
    backup as compose_backup, import_project, members::active_app_members, project_name,
};
pub use logs::app_logs;
pub(crate) use logs::{export_status as log_export_status, log_tools};
pub(crate) use volume::project as project_storage;
pub mod daemon;
pub mod registry;

// Let the daemon finish the full configured stop period before the client times out.
const MAX_STOP_SECONDS: u16 = 120;
const STOP_REQUEST_SECONDS: u64 = MAX_STOP_SECONDS as u64 + 15;

pub(crate) fn hex_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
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

fn append_pairs(args: &mut Vec<String>, flag: &str, pairs: &[String]) -> Result<()> {
    ensure!(pairs.len() <= 64, "too many {flag} entries");
    let mut keys = std::collections::HashSet::new();
    for pair in pairs {
        let (key, value) = pair.split_once('=').context("expected key=value")?;
        ensure!(
            pair.len() <= 4096
                && !pair.chars().any(char::is_control)
                && valid_name(key)
                && keys.insert(key)
                && (flag == "--label" || !value.is_empty())
                && !(flag == "--label"
                    && [
                        "com.docker.compose.",
                        "com.docker.swarm.",
                        "io.armilore.",
                        "io.kubernetes."
                    ]
                    .iter()
                    .any(|prefix| key.starts_with(*prefix)))
                && !(flag == "--opt" && key == "parent"),
            "invalid, reserved or duplicate {flag} key"
        );
        args.extend([flag.into(), pair.clone()]);
    }
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Action {
    pub action: String,
    pub target: String,
    force: bool,
    platform: String,
    image_options: images::ImageOptions,
    value: String,
    network: String,
    network_options: network::NetworkOptions,
    volume_options: volume::VolumeOptions,
    volume_swap: Option<volume::Swap>,
    endpoint: network::Endpoint,
    restart: String,
    options: container::CreateOptions,
    pids: Option<u32>,
    cpu_shares: Option<u32>,
    memory_reservation: Option<u32>,
    restart_retries: Option<u16>,
    cpus: Option<f64>,
    memory: Option<u32>,
    ports: Vec<ports::PortMapping>,
    publish_all: bool,
    environment: String,
    volume: String,
    mount: String,
    mounts: Vec<mounts::Mount>,
    targets: Vec<String>,
    updates: std::collections::BTreeMap<String, batch::Update>,
    batch_member: Option<batch::Member>,
    replica_only: bool,
    pub(crate) yaml: String,
    revision: String,
    dotenv: Option<String>,
    env_revision: Option<String>,
    remove_dotenv: bool,
    pull_always: bool,
    start_after_replace: bool,
    reconfigure: Option<replacement::Edits>,
    confirm: String,
}

fn validate_ids(ids: &[String]) -> Result<()> {
    ensure!((1..=100).contains(&ids.len()), "select 1 to 100 resources");
    let mut seen = std::collections::HashSet::new();
    ensure!(
        ids.iter().all(|id| hex_id(id) && seen.insert(id)),
        "invalid or duplicate resource ID"
    );
    Ok(())
}

impl Action {
    pub(crate) fn completed_status(&self, output: &str) -> &'static str {
        if replacement_batch(&self.action)
            && output.lines().any(|line| line.starts_with("[failed] "))
        {
            return if output.lines().any(|line| line.starts_with("[ok] ")) {
                "partial"
            } else {
                "failed"
            };
        }
        if self.action == "container.commit" {
            return images::commit::status(output);
        }
        "success"
    }

    fn validate_targets(&self) -> Result<()> {
        validate_ids(&self.targets)
    }

    pub(crate) fn is_rollout(&self) -> bool {
        matches!(
            self.action.as_str(),
            "compose.rollout" | "compose.recover" | "compose.dismiss"
        )
    }
    pub(crate) fn task_target(&self) -> String {
        if self.action == "container.commit" {
            format!("{} → {}", self.confirm, self.value)
        } else if self.action == "image.tag" {
            format!("{} → {}", self.target, self.value)
        } else if let Some(swap) = &self.volume_swap {
            format!("{} / {} → {}", self.confirm, swap.source, swap.destination)
        } else if self.replaces_container() {
            self.confirm.clone()
        } else if self.is_rollout() || self.action.starts_with("compose.service.") {
            let mut target = format!("{} / {}", self.target, self.value);
            if self.replica_only
                && let Some(id) = self.confirm.get(..12)
            {
                target.push_str(" / ");
                target.push_str(id);
            }
            target
        } else {
            self.target.clone()
        }
    }
    /// The controller expands batches. Agents only run one typed operation per request.
    pub(crate) fn validate_remote(&self, method: &str, controller: bool) -> Result<Vec<String>> {
        let op = self.action.as_str();
        let supported = match method {
            "docker.compose" => op.starts_with("compose."),
            "docker.manage" => {
                (controller && op.starts_with("batch."))
                    || matches!(
                        op,
                        "start"
                            | "stop"
                            | "restart"
                            | "pause"
                            | "unpause"
                            | "kill"
                            | "rename"
                            | "update"
                            | "container.create"
                            | "container.commit"
                            | "container.replace"
                            | "container.rollback"
                            | "container.finish"
                            | "container.remove"
                            | "image.pull"
                            | "image.push"
                            | "image.build"
                            | "image.load"
                            | "image.save"
                            | "image.prune"
                            | "container.prune"
                            | "network.prune"
                            | "volume.prune"
                            | "builder.prune"
                            | "image.tag"
                            | "image.remove"
                            | "volume.switch"
                            | "volume.backup"
                            | "volume.verify"
                            | "volume.restore"
                            | "volume.discard"
                            | "volume.create"
                            | "volume.remove"
                            | "network.create"
                            | "network.remove"
                            | "network.connect"
                            | "network.disconnect"
                    )
            }
            _ => false,
        };
        ensure!(supported, "unsupported remote Docker operation");
        if controller {
            self.validate()
        } else {
            self.validate_member()
        }
    }

    pub fn validate(&self) -> Result<Vec<String>> {
        ensure!(
            self.batch_member.is_none(),
            "unexpected replacement receipt request"
        );
        self.validate_member()
    }

    fn validate_member(&self) -> Result<Vec<String>> {
        let t = self.target.as_str();
        let v = self.value.as_str();
        let a = self.action.as_str();
        ensure!(
            self.updates.is_empty() || replacement_batch(a),
            "unexpected replacement plan"
        );
        ensure!(
            (a == "volume.switch") == self.volume_swap.is_some(),
            "unexpected volume switch parameters"
        );
        if let Some(swap) = &self.volume_swap {
            swap.validate()?;
            ensure!(
                self.batch_member.is_none() && !self.pull_always && self.targets.is_empty(),
                "volume switch must retain the container image"
            );
        }
        if let Some(member) = &self.batch_member {
            ensure!(
                self.reconfigure.is_none() && !self.start_after_replace && member.valid(self),
                "unexpected replacement batch member"
            );
        }
        ensure!(
            self.reconfigure.is_none() || a == "container.replace",
            "unexpected container edits"
        );
        ensure!(
            !self.replica_only || a.starts_with("compose.service."),
            "unexpected replica operation"
        );
        if matches!(
            a,
            "image.prune" | "image.load" | "image.save" | "image.build" | "container.commit"
        ) {
            return self.validate_image();
        }
        if a.ends_with(".prune") {
            return prune::validate(self);
        }
        if a.starts_with("batch.") {
            self.validate_batch()?;
            return Ok(Vec::new());
        }
        if a == "docker.setup" {
            ensure!(t == "docker" && self.confirm == t, "confirm Docker setup");
            if !v.is_empty() {
                daemon::registry_origin(v)?;
            }
            return Ok(Vec::new());
        }
        if a.starts_with("image.") {
            ensure!(image(t), "invalid image reference");
        } else {
            ensure!(valid_name(t), "invalid Docker name or ID");
        }
        if a.ends_with(".remove") || matches!(a, "compose.down" | "kill") {
            ensure!(self.confirm == t, "confirm the exact target");
        }
        let fixed: &[&str] = match a {
            "start" | "stop" | "restart" | "pause" | "unpause" | "kill" => &["container", a, t],
            "container.remove" if self.force => &["container", "rm", "--force", t],
            "container.remove" => &["container", "rm", t],
            "rename" => {
                ensure!(valid_name(v), "invalid name");
                &["rename", t, v]
            }
            "image.pull" => {
                let mut args = vec!["pull".to_owned()];
                self.append_platform(&mut args)?;
                args.push(t.to_owned());
                return Ok(args);
            }
            "image.push" => {
                ensure!(
                    self.confirm == t && t.contains('/') && !t.contains('@'),
                    "confirm the destination image tag"
                );
                &["push", t]
            }
            "image.tag" => {
                images::tag_reference(v)?;
                return Ok(Vec::new());
            }
            "image.remove" => &["image", "rm", t],
            "volume.backup" | "volume.restore" | "volume.verify" | "volume.discard" => {
                volume::validate(self)?;
                return Ok(Vec::new());
            }
            "volume.create" => return self.volume_options.create(t),
            "volume.remove" => {
                ensure!(
                    hex_id(&self.revision),
                    "review volume metadata before deletion"
                );
                &["volume", "rm", t]
            }
            "network.create" => {
                ensure!(!network::reserved(t), "reserved Docker network");
                return self.network_options.create(t);
            }
            "network.remove" => {
                ensure!(!network::reserved(t), "reserved Docker network");
                &["network", "rm", t]
            }
            "network.connect" | "network.disconnect" => {
                ensure!(
                    valid_name(v) && !matches!(t, "host" | "none"),
                    "invalid container or network"
                );
                let mut args = vec!["network".into()];
                if a == "network.connect" {
                    args.push("connect".into());
                    self.endpoint.append(&mut args, t, false)?;
                } else {
                    args.push("disconnect".into());
                }
                args.extend([t.to_owned(), v.to_owned()]);
                return Ok(args);
            }
            "update" => {
                let mut args = vec!["update".into()];
                self.limits(&mut args)?;
                ensure!(args.len() > 1, "no resource changes");
                args.push(t.into());
                return Ok(args);
            }
            "container.create" => return self.create_container(),
            "container.replace" | "container.rollback" | "container.finish" | "volume.switch" => {
                return replacement::validate(self);
            }
            "compose.save"
            | "compose.rollout"
            | "compose.recover"
            | "compose.dismiss"
            | "compose.apply"
            | "compose.start"
            | "compose.up"
            | "compose.down"
            | "compose.stop"
            | "compose.restart"
            | "compose.pull"
            | "compose.remove"
            | "compose.service.start"
            | "compose.service.stop"
            | "compose.service.restart" => {
                compose::validate(self)?;
                return Ok(Vec::new());
            }
            _ => bail!("unsupported Docker operation"),
        };
        Ok(fixed.iter().map(|s| s.to_string()).collect())
    }

    fn append_platform(&self, args: &mut Vec<String>) -> Result<()> {
        if !self.platform.is_empty() {
            ensure!(
                matches!(
                    self.platform.as_str(),
                    "linux/amd64"
                        | "linux/arm64"
                        | "linux/arm/v7"
                        | "linux/386"
                        | "linux/ppc64le"
                        | "linux/s390x"
                        | "linux/riscv64"
                ),
                "invalid image platform"
            );
            args.extend(["--platform".into(), self.platform.clone()]);
        }
        Ok(())
    }

    fn replaces_container(&self) -> bool {
        matches!(
            self.action.as_str(),
            "container.replace" | "container.rollback" | "container.finish" | "volume.switch"
        )
    }

    pub(crate) fn progress_kind(&self) -> Option<&'static str> {
        if self.tracks_image()
            || self.replaces_container()
            || matches!(self.action.as_str(), "volume.backup" | "volume.restore")
        {
            Some("image_progress")
        } else if self.is_rollout()
            || self.action == "compose.apply"
            || self.action.starts_with("compose.service.")
        {
            Some("compose_progress")
        } else {
            None
        }
    }

    fn tracks_image(&self) -> bool {
        matches!(
            self.action.as_str(),
            "image.pull"
                | "image.push"
                | "image.build"
                | "image.load"
                | "image.save"
                | "container.commit"
        )
    }

    pub async fn execute(
        &self,
        layout: &crate::config::Layout,
        args: &[String],
        remote: bool,
        publish: impl Fn(String) + Sync + Send,
    ) -> Result<String> {
        if self.replaces_container() {
            if self.reconfigure.is_some() {
                self.check_mount_sources(layout, remote)?;
            }
            return replacement::execute(layout, self, &publish).await;
        }
        match self.action.as_str() {
            "container.remove" | "start" | "restart" | "stop" | "pause" | "unpause" | "kill"
            | "rename" | "update" => replacement::guard(layout, &self.target).await?,
            "image.remove" | "image.pull" => {
                compose::rollout::protection::image(layout, &self.target).await?
            }
            "volume.backup" | "volume.restore" | "volume.verify" | "volume.discard" => {
                return volume::execute(layout, self, &publish).await;
            }
            "volume.remove" => volume::verify_remove(&self.target, &self.revision).await?,
            "network.remove" => network::check_remove(&self.target).await?,
            "network.connect" | "network.disconnect" => {
                replacement::guard(layout, &self.value).await?
            }
            _ => {}
        }
        if self.action == "image.tag" {
            return images::tag_image(&self.target, &self.value).await;
        }
        if self.tracks_image() || self.action == "image.prune" {
            return self.execute_image(layout, args, remote, &publish).await;
        }
        ensure!(
            !self.action.starts_with("batch."),
            "batch operations require a local task"
        );
        if self.action.ends_with(".prune") && self.action != "builder.prune" {
            prune::recheck(self, layout).await?;
        }
        if self.action == "docker.setup" {
            // A multilingual installer can exceed Linux's per-argument limit.
            // Feed the embedded source to bash, keeping the action fixed.
            let script = include_str!("../install.sh").replace("\r\n", "\n");
            let mut bash = Command::new("bash");
            bash.env_clear()
                .env(
                    "PATH",
                    "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                )
                .env("HOME", "/root")
                .env("LANG", "C.UTF-8")
                .env("LC_ALL", "C.UTF-8");
            let installed = cli::execute(
                bash,
                &["--noprofile", "--norc", "-s", "--", "--docker-only"],
                1200,
                128 * 1024,
                cli::Streams::Script(&script),
                None,
            )
            .await?;
            if !self.value.is_empty() {
                daemon::configure_registry_mirror(&self.value)
                    .await
                    .context(
                        "Docker is installed, but the registry mirror could not be configured",
                    )?;
            }
            prepare_bridge().await;
            return Ok(installed.out.trim().to_owned());
        }
        if self.action.starts_with("compose.") {
            return compose::execute(layout, self, &publish).await;
        }
        let args: Vec<_> = args.iter().map(String::as_str).collect();
        if self.action == "volume.create" {
            let names = run(
                &["volume", "ls", "--format", "{{.Name}}"],
                20,
                4 * 1024 * 1024,
            )
            .await?;
            ensure!(
                !names.lines().any(|s| s == self.target),
                "a volume with this name already exists"
            );
        }
        if self.action == "container.create" {
            self.check_mount_sources(layout, remote)?;
            run_input(&args, 900, 32 * 1024, &self.environment).await
        } else {
            run(&args, 900, 32 * 1024).await
        }
    }
}
