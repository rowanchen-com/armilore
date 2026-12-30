//! Docker inventory and detail projections shared by the local panel and enrolled nodes.
use super::{compose, image, images, logs, rows, run, valid_name};
use crate::config::Layout;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

/// Reuse one bounded inventory for the dashboard count, target selector and alarms.
/// An unavailable daemon or a partial response is not an empty inventory.
pub(crate) async fn container_health() -> Result<Vec<(String, Option<bool>)>> {
    let output = super::execute_cli(
        tokio::process::Command::new("docker"),
        &[
            "ps",
            "-a",
            "--format",
            "{{.Names}}\t{{.State}}\t{{.Status}}",
        ],
        3,
        4 * 1024 * 1024,
        "",
        None,
    )
    .await?;
    ensure!(!output.truncated, "incomplete container health inventory");
    output
        .out
        .lines()
        .filter(|row| !row.is_empty())
        .map(|row| {
            let mut fields = row.splitn(3, '\t');
            let name = fields.next().context("missing container name")?;
            let state = fields.next().context("missing container state")?;
            let status = fields.next().context("missing container status")?;
            ensure!(valid_name(name), "invalid container name");
            let healthy = match state {
                "running" if status.contains("(health: starting)") => None,
                "running" => Some(!status.contains("(unhealthy)")),
                "exited" | "dead" | "paused" | "created" => Some(false),
                _ => None,
            };
            Ok((name.to_owned(), healthy))
        })
        .collect()
}

pub(crate) fn container_tools(kind: &str, layout: &Layout) -> Option<Value> {
    matches!(kind, "containers" | "images").then(|| {
        json!({
            "docker":layout.docker_dir, "sites":layout.sites_dir,
            "image_check":kind=="containers", "batch_replace":kind=="containers", "reconfigure":kind=="containers", "max_stop_seconds":super::MAX_STOP_SECONDS, "ulimits":super::container::ULIMITS
        })
    })
}

pub(crate) fn protect(layout: &Layout, kind: &str, items: &mut Vec<Value>) -> Result<Value> {
    compose::rollout::protection::annotate(layout, kind, items)?;
    super::replacement::inventory(layout, kind, items)
}

pub async fn list(kind: &str, base: &Path) -> Result<Vec<Value>> {
    if kind == "volumes" {
        // Keep the basic list available for non-local Docker contexts without
        // claiming that their references are known.
        if let Ok(Ok(items)) =
            tokio::time::timeout(std::time::Duration::from_secs(7), super::volume::list()).await
        {
            return Ok(items);
        }
    }
    // Project links need two specific labels. Do not collect commands, arbitrary
    // labels or an entire Config from every container just to draw the table.
    let container_fmt = concat!(
        r#"{"ID":{{json .ID}},"Names":{{json .Names}},"Image":{{json .Image}},"#,
        r#""Ports":{{json .Ports}},"Networks":{{json .Networks}},"State":{{json .State}},"#,
        r#""Status":{{json .Status}},"CreatedAt":{{json .CreatedAt}},"RunningFor":{{json .RunningFor}},"#,
        r#""ComposeProject":{{json (.Label "com.docker.compose.project")}},"#,
        r#""ComposeService":{{json (.Label "com.docker.compose.service")}}}"#
    );
    let fmt = "{{json .}}";
    let args: &[&str] = match kind {
        "containers" => &["ps", "-a", "--no-trunc", "--format", container_fmt],
        "images" => &["image", "ls", "--no-trunc", "--format", fmt],
        "networks" => &["network", "ls", "--no-trunc", "--format", fmt],
        "volumes" => &["volume", "ls", "--format", fmt],
        "compose" => return compose::projects(base).await,
        _ => bail!("unknown resource"),
    };
    let mut items = rows(&run(args, 20, 8 * 1024 * 1024).await?)?;
    for item in &mut items {
        if let Some(map) = item.as_object_mut() {
            if kind == "containers" {
                if !map
                    .get("ComposeProject")
                    .and_then(Value::as_str)
                    .is_some_and(valid_name)
                {
                    map.remove("ComposeProject");
                    map.remove("ComposeService");
                }
                continue;
            }
            map.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "ID" | "Name"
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
    if kind == "images" && !items.is_empty() {
        // Leave headroom for the agent RPC even when the daemon is slow.
        if tokio::time::timeout(
            std::time::Duration::from_secs(8),
            images::annotate(&mut items),
        )
        .await
        .is_err()
        {
            tracing::debug!("Docker image references unavailable before inventory deadline");
        }
    }
    Ok(items)
}

#[derive(Deserialize)]
pub struct StatsRequest {
    ids: Vec<String>,
}

/// A single non-streaming invocation for the running containers on the current page.
/// Empty input would otherwise cause the CLI to sample the entire host.
pub async fn sample(request: StatsRequest) -> Result<Value> {
    super::validate_ids(&request.ids)?;
    let mut args = vec![
        "stats",
        "--no-stream",
        "--no-trunc",
        "--format",
        "{{json .}}",
    ];
    args.extend(request.ids.iter().map(String::as_str));
    let raw = run(&args, 15, 512 * 1024).await?;
    let mut samples = serde_json::Map::new();
    for row in rows(&raw)? {
        let Some(id) = row["ID"]
            .as_str()
            .filter(|id| super::hex_id(id))
            .or_else(|| row["Container"].as_str())
        else {
            continue;
        };
        if request.ids.iter().any(|expected| expected == id) {
            samples.insert(
                id.to_owned(),
                json!({
                    "CPUPerc": row["CPUPerc"],
                    "MemUsage": row["MemUsage"],
                    "MemPerc": row["MemPerc"],
                    "PIDs": row["PIDs"],
                    "BlockIO": row["BlockIO"],
                    "NetIO": row["NetIO"],
                }),
            );
        }
    }
    ensure!(
        !samples.is_empty(),
        "Docker returned no matching container statistics"
    );
    Ok(Value::Object(samples))
}

#[derive(Deserialize)]
pub struct Detail {
    kind: String,
    target: String,
    tail: Option<u16>,
    since: Option<u32>,
    start: Option<u64>,
    end: Option<u64>,
    member: Option<String>,
    export: Option<bool>,
    image_tag: Option<String>,
    snapshot: Option<String>,
    service: Option<String>,
}

impl Detail {
    pub(crate) fn log_export_target(&self) -> Option<String> {
        if self.export != Some(true) {
            return None;
        }
        let scope = match self.kind.as_str() {
            "logs" => None,
            "compose_logs" => self.member.as_deref(),
            "compose_service_logs" => self.service.as_deref(),
            _ => return None,
        };
        let mut target = self.target.clone();
        if let Some(name) = scope {
            target.push('/');
            target.push_str(name);
        }
        Some(
            target
                .chars()
                .filter(|c| !c.is_control())
                .take(520)
                .collect(),
        )
    }
}

pub async fn detail(layout: &Layout, query: Detail) -> Result<Value> {
    let kind = query.kind.as_str();
    let target = query.target.as_str();
    if kind == "container_states" && target == "system" {
        let fmt = r#"{"State":{{json .State}},"Status":{{json .Status}}}"#;
        let raw = run(&["ps", "-a", "--format", fmt], 12, 4 * 1024 * 1024).await?;
        return Ok(Value::Array(rows(&raw)?));
    }
    if kind == "volume_snapshots" && target == "system" {
        return super::volume::list_snapshots(layout);
    }
    if kind == "volume_sizes" && target == "system" {
        return super::volume::measure().await;
    }
    if kind == "image_check" {
        return images::check::container(target, None).await;
    }
    if kind == "commit_preview" {
        return images::commit::preview(
            layout,
            target,
            query.image_tag.as_deref().unwrap_or_default(),
        )
        .await;
    }
    if kind == "replacement" {
        return super::replacement::preview(layout, target).await;
    }
    if kind == "prune_candidates" {
        return Ok(json!({"items":super::prune::candidates(target,layout).await?}));
    }
    if kind == "image" {
        ensure!(image(target), "invalid image reference");
        let mut list = rows(&run(&["image", "inspect", target], 20, 4 * 1024 * 1024).await?)?;
        let item = list.pop().context("image not found")?;
        return Ok(
            json!({"ID":item["Id"],"Tags":item["RepoTags"],"Digests":item["RepoDigests"],
           "Created":item["Created"],"Architecture":item["Architecture"],"OS":item["Os"],"Variant":item["Variant"],
           "Author":item["Author"], "Comment":item["Comment"], "Layers":item["RootFS"]["Layers"],
           "Size":item["Size"],"Ports":item["Config"]["ExposedPorts"],"Volumes":item["Config"]["Volumes"]}),
        );
    }
    ensure!(valid_name(target), "invalid resource name");
    if kind == "volume" {
        return super::volume::detail(target).await;
    }
    if kind == "compose" {
        return compose::read(
            layout,
            target,
            query.snapshot.as_deref().unwrap_or_default(),
        )
        .await;
    }
    if kind == "compose_rollout" {
        let service = query
            .service
            .as_deref()
            .context("select a Compose service")?;
        return compose::rollout::preview(layout, target, service).await;
    }
    if kind == "compose_services" {
        return compose::members::read(layout, target).await;
    }
    if kind == "compose_archives" && target == "projects" {
        return compose::archives(layout).await;
    }
    if matches!(kind, "logs" | "compose_logs" | "compose_service_logs") {
        let service = if kind == "compose_service_logs" {
            let name = query
                .service
                .as_deref()
                .context("select a Compose service")?;
            ensure!(
                !name.is_empty() && name.len() <= 255 && !name.chars().any(char::is_control),
                "invalid service label"
            );
            Some(name)
        } else {
            None
        };
        let window = logs::Window::new(
            query.tail.unwrap_or(200),
            query.since.unwrap_or(0),
            query.start,
            query.end,
            query.export.unwrap_or_default(),
        )?;
        return logs::read(
            target,
            kind != "logs",
            service,
            query.member.as_deref(),
            window,
        )
        .await;
    }
    let args: &[&str] = match kind {
        "stats" => &["stats", "--no-stream", "--format", "{{json .}}", target],
        "inspect" => &["container", "inspect", target],
        "network" => &["network", "inspect", target],
        _ => bail!("unknown detail"),
    };
    let mut list = rows(&run(args, 20, 4 * 1024 * 1024).await?)?;
    let item = list.pop().context("Docker returned no result")?;
    Ok(match kind {
        "inspect" => container_details(&item),
        "network" => {
            json!({"ID":item["Id"],"Name":item["Name"],"Driver":item["Driver"],"Created":item["Created"],"Labels":item["Labels"],"Internal":item["Internal"],"Scope":item["Scope"],"IPAM":item["IPAM"]["Config"],"Containers":item["Containers"]})
        }
        _ => item,
    })
}

// Health-check commands and stdout may contain application credentials.
// Only project the execution data needed to diagnose failed checks.
fn container_details(item: &Value) -> Value {
    let state = &item["State"];
    let health = &state["Health"];
    let checks: Vec<_> = health["Log"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(5)
        .map(|v| json!({"Start":v["Start"],"End":v["End"],"ExitCode":v["ExitCode"]}))
        .collect();
    let host = &item["HostConfig"];
    let config = &item["Config"];
    json!({
        "ID":item["Id"], "Name":item["Name"], "Created":item["Created"],
        "Image":config["Image"], "ImageID":item["Image"], "User":config["User"], "Hostname":config["Hostname"],
        "WorkingDir":config["WorkingDir"], "ReadOnlyRootfs":host["ReadonlyRootfs"],
        "State":state["Status"], "StartedAt":state["StartedAt"], "FinishedAt":state["FinishedAt"],
        "ExitCode":state["ExitCode"], "OOMKilled":state["OOMKilled"],
        "Health":health["Status"], "HealthFailures":health["FailingStreak"], "HealthChecks":checks,
        "RestartCount":item["RestartCount"], "RestartPolicy":host["RestartPolicy"],
        "CPUs":host["NanoCpus"].as_f64().unwrap_or_default()/1e9,
        "MemoryMiB":host["Memory"].as_u64().unwrap_or_default()/1048576,
        "MemoryReservationMiB":host["MemoryReservation"].as_u64().unwrap_or_default()/1048576,
        "PidsLimit":host["PidsLimit"], "CpuShares":host["CpuShares"],
        "PortBindings":host["PortBindings"], "ExposedPorts":config["ExposedPorts"],
        "PublishAllPorts":host["PublishAllPorts"], "Ports":item["NetworkSettings"]["Ports"], "Networks":item["NetworkSettings"]["Networks"],
        "Mounts":item["Mounts"], "Runtime":runtime_details(config,host)
    })
}

// Return the selected options only. Raw Config and HostConfig also include sensitive values.
fn runtime_details(config: &Value, host: &Value) -> Value {
    let no_privileges = host["SecurityOpt"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|entry| {
            matches!(
                entry.as_str(),
                Some("no-new-privileges" | "no-new-privileges=true")
            )
        });
    let tmpfs:Vec<_>=host["Mounts"].as_array().into_iter().flatten()
        .filter(|entry|entry["Type"]=="tmpfs")
        .map(|entry|json!({"Target":entry["Target"],"Size":entry["TmpfsOptions"]["SizeBytes"],"Mode":entry["TmpfsOptions"]["Mode"]}))
        .collect();
    json!({
        "ExtraHosts":host["ExtraHosts"], "Dns":host["Dns"], "Ulimits":host["Ulimits"],
        "NoNewPrivileges":no_privileges, "CapDrop":host["CapDrop"], "AutoRemove":host["AutoRemove"],
        "StopSignal":config["StopSignal"], "StopTimeout":config["StopTimeout"],
        "OpenStdin":config["OpenStdin"],"Tty":config["Tty"],"Init":host["Init"], "Tmpfs":tmpfs
    })
}
