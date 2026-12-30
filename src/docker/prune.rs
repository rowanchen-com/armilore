//! Apply the same eligibility rules when listing candidates and under the Docker task lock.
use super::{Action, hex_id, rows, run};
use anyhow::{Result, bail, ensure};
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn validate(req: &Action) -> Result<Vec<String>> {
    ensure!(
        req.target == "system" && req.confirm == req.action,
        "confirm exact prune action name"
    );
    let kind = match req.action.as_str() {
        "container.prune" => "container",
        "network.prune" => "network",
        "volume.prune" => "volume",
        "builder.prune" => {
            ensure!(
                req.targets.is_empty() && matches!(req.value.as_str(), "24h" | "168h" | "720h"),
                "choose a build cache retention period"
            );
            return Ok(vec![
                "builder".into(),
                "prune".into(),
                "--force".into(),
                "--filter".into(),
                format!("until={}", req.value),
            ]);
        }
        _ => bail!("unsupported cleanup action"),
    };
    req.validate_targets()?;
    let mut args = vec![kind.to_owned(), "rm".to_owned()];
    args.extend_from_slice(&req.targets);
    Ok(args)
}

pub(super) async fn candidates(action: &str, layout: &crate::config::Layout) -> Result<Vec<Value>> {
    let args: &[&str] = match action {
        "container.prune" => &[
            "ps",
            "-a",
            "--no-trunc",
            "--filter",
            "status=created",
            "--filter",
            "status=exited",
            "--filter",
            "status=dead",
            "--format",
            r#"{"ID":{{json .ID}},"Name":{{json .Names}},"Image":{{json .Image}},"State":{{json .State}},"Status":{{json .Status}},"CreatedAt":{{json .CreatedAt}},"ComposeProject":{{json (.Label "com.docker.compose.project")}},"ComposeService":{{json (.Label "com.docker.compose.service")}}}"#,
        ],
        "network.prune" => &[
            "network",
            "ls",
            "--no-trunc",
            "--filter",
            "type=custom",
            "--filter",
            "scope=local",
            "--format",
            r#"{"ID":{{json .ID}},"Name":{{json .Name}},"Driver":{{json .Driver}},"Scope":{{json .Scope}}}"#,
        ],
        // A 64-character name alone does not distinguish anonymous from named volumes.
        "volume.prune" => &[
            "volume",
            "ls",
            "--filter",
            "dangling=true",
            "--filter",
            "driver=local",
            "--filter",
            "label=com.docker.volume.anonymous",
            "--format",
            r#"{"ID":{{json .Name}},"Driver":{{json .Driver}},"Mountpoint":{{json .Mountpoint}}}"#,
        ],
        _ => bail!("unsupported cleanup preview"),
    };
    let mut items = rows(&run(args, 12, 4 * 1024 * 1024).await?)?;
    items.retain(|item| item["ID"].as_str().is_some_and(hex_id));
    if action == "network.prune" && !items.is_empty() {
        // Stopped containers also retain their network configuration.
        let networks = run(
            &["ps", "-a", "--format", "{{.Networks}}"],
            12,
            4 * 1024 * 1024,
        )
        .await?;
        let connected: HashSet<_> = networks
            .lines()
            .flat_map(|line| line.split(','))
            .map(str::trim)
            .collect();
        items.retain(|item| {
            item["Scope"] == "local"
                && item["Name"].as_str().is_some_and(|name| {
                    !matches!(name, "bridge" | "host" | "none") && !connected.contains(name)
                })
        });
    }
    if action == "container.prune" {
        super::protect(layout, "containers", &mut items)?;
        items.retain(|row| row["Protected"] != true);
    }
    Ok(items)
}

pub(super) async fn recheck(req: &Action, layout: &crate::config::Layout) -> Result<()> {
    let items = candidates(&req.action, layout).await?;
    let eligible: HashSet<_> = items.iter().filter_map(|row| row["ID"].as_str()).collect();
    ensure!(
        req.targets.iter().all(|id| eligible.contains(id.as_str())),
        "resources changed since preview; refresh before cleanup"
    );
    Ok(())
}
