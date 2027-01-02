//! Typed Docker RPCs for enrolled nodes. Keep the terminal permission independent.
use super::mutation_lock;
use crate::config::Layout;
use crate::docker::{self, Action};
use anyhow::{Result, ensure};
use serde_json::{Value, json};

pub(super) async fn list(layout: &Layout, terminal: bool, params: &Value) -> Result<Value> {
    let kind = params["kind"].as_str().unwrap_or("containers");
    let base = layout.docker_dir.join("compose");
    ensure!(
        !layout.docker_dir.is_symlink(),
        "unexpected Docker directory symlink"
    );
    match docker::list(kind, &base).await {
        Ok(mut items) => {
            let replacements = docker::protect(layout, kind, &mut items)?;
            let mut data = json!({
                "available":true, "items":items, "replacements":replacements,
                "docker_overview":true, "scoped_prune":true, "batch_stats":kind=="containers",
                "compose_manage":true, "compose_history":kind=="compose",
                "volume_snapshots":kind=="volumes",
                "volume_switch":kind=="volumes",
                "compose_services":matches!(kind, "containers" | "compose"),
                "manage":true, "terminal":terminal,
                "container_files":kind=="containers" && terminal,
                "log_tools":docker::log_tools(kind),
                "container_tools":docker::container_tools(kind,layout),
                "image_tools":docker::image_paths(kind,layout)
            });
            if kind == "networks" {
                let mut names = std::fs::read_dir("/sys/class/net")
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
                    .filter(|name| name != "lo")
                    .collect::<Vec<_>>();
                names.sort();
                data["interfaces"] = json!(names);
            }
            Ok(data)
        }
        Err(e) => {
            let requirements = docker::daemon::requirements(kind == "compose", false).await;
            Ok(json!({
                "available": false, "items": [], "error": e.to_string(), "requirements": requirements
            }))
        }
    }
}

// Only one Docker mutation runs per agent. An unrelated request must never
// receive another job's progress, including when two pulls target the same tag.
#[derive(Default)]
pub(super) struct LiveTransfer(std::sync::Mutex<Option<(uuid::Uuid, String)>>);

impl LiveTransfer {
    fn read(&self, id: uuid::Uuid) -> String {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .filter(|(active, _)| *active == id)
            .map(|(_, s)| s.clone())
            .unwrap_or_default()
    }

    async fn run(
        &self,
        layout: &Layout,
        id: uuid::Uuid,
        req: &Action,
        args: &[String],
    ) -> Result<String> {
        let result = req
            .execute(layout, args, true, |text| {
                *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some((id, text));
            })
            .await;
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
        result
    }
}

pub(super) async fn detail(
    layout: &Layout,
    transfer: &LiveTransfer,
    params: &Value,
) -> Result<Value> {
    ensure!(
        !layout.docker_dir.is_symlink(),
        "unexpected Docker directory symlink"
    );
    let kind = params["kind"].as_str().unwrap_or("");
    let target = params["target"].as_str().unwrap_or("");
    if kind == "batch_stats" && target == "containers" {
        return docker::sample(serde_json::from_value(params.clone())?).await;
    }
    if target == "system" {
        match kind {
            "overview" => return Ok(docker::daemon::overview(layout, false).await),
            "disk_usage" => return Ok(json!({"items":docker::daemon::disk_usage().await?})),
            _ => {}
        }
    }
    if matches!(kind, "image_progress" | "compose_progress") {
        return Ok(json!({"output":transfer.read(uuid::Uuid::parse_str(target)?)}));
    }
    docker::detail(layout, serde_json::from_value(params.clone())?).await
}

pub(super) async fn change(
    layout: &Layout,
    transfer: &LiveTransfer,
    method: &str,
    mut params: Value,
) -> Result<Value> {
    let progress = params
        .as_object_mut()
        .and_then(|obj| obj.remove("transfer_id"));
    let req: Action = serde_json::from_value(params)?;
    let args = req.validate_remote(method, false)?;
    let _guard = mutation_lock("docker").await?;
    ensure!(
        !layout.docker_dir.is_symlink(),
        "unexpected Docker directory symlink"
    );
    let outcome = if let Some(progress) = progress {
        let id = uuid::Uuid::parse_str(
            progress
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("invalid transfer id"))?,
        )?;
        ensure!(req.progress_kind().is_some(), "unexpected progress ID");
        transfer.run(layout, id, &req, &args).await
    } else {
        req.execute(layout, &args, true, |_| {}).await
    };
    match outcome {
        Ok(output) => Ok(json!({"output":output})),
        Err(e) if req.action.starts_with("compose.service.") && e.to_string().starts_with('[') => {
            // Keep the structured per-replica report intact across the RPC.
            Ok(json!({"error":format!("{e:#}")}))
        }
        Err(e) if method == "docker.manage" && !e.to_string().starts_with("Docker timeout") => {
            // Preserve item failures separately from transport/binding errors.
            let message = e.to_string().chars().take(4096).collect::<String>();
            Ok(json!({"error": message}))
        }
        Err(e) if e.to_string().starts_with("Docker ") => anyhow::bail!(
            "{} failed. Check the remote project and Docker daemon.",
            req.action
        ),
        Err(e) => Err(anyhow::anyhow!("{e:#}")),
    }
}
