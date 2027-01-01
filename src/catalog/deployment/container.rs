//! Verify the live Compose project before acting on an installed container.
use crate::ops::bounded_output;
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use tokio::process::Command;

pub(crate) fn name(instance: &str, advanced: &crate::catalog::ContainerAdvancedConfig) -> String {
    let name = advanced.container_name.trim();
    if name.is_empty() {
        format!("armilore-{instance}")
    } else {
        name.to_owned()
    }
}

#[derive(Serialize)]
pub(crate) struct Live {
    pub(crate) container_id: String,
    pub(crate) image_id: String,
    pub(crate) image: String,
    pub(crate) status: String,
    pub(crate) started_at: String,
}

// A failed inspect is not proof of absence. Verify both the name and the
// project before offering to replace a missing service.
pub(crate) async fn inspect(name: &str, instance: &str) -> Result<Option<Live>> {
    ensure!(
        crate::docker::valid_name(name) && crate::docker::project_name(instance),
        "invalid container name"
    );
    let project = format!("armilore-{instance}");
    let mut command = Command::new("docker");
    command.args(["container","inspect","--format",
        r#"{{index .Config.Labels "com.docker.compose.project"}}|{{.Id}}|{{.Image}}|{{.Config.Image}}|{{.State.Status}}|{{.State.StartedAt}}|{{.Name}}"#, name]);
    let Ok(row) = bounded_output(&mut command, 4).await else {
        for filter in [
            format!("name={name}"),
            format!("label=com.docker.compose.project={project}"),
        ] {
            let mut list = Command::new("docker");
            list.args([
                "container",
                "ls",
                "-a",
                "--filter",
                &filter,
                "--format",
                "{{.Names}}",
            ]);
            let names = bounded_output(&mut list, 4)
                .await
                .context("could not query the Docker engine")?;
            ensure!(
                names.is_empty()
                    || (filter.starts_with("name=") && !names.lines().any(|v| v == name)),
                "cannot establish ownership of the existing deployment"
            );
        }
        return Ok(None);
    };
    let columns = row.split('|').collect::<Vec<_>>();
    let [
        owner,
        container_id,
        image_id,
        image,
        status,
        started_at,
        actual_name,
    ] = columns.as_slice()
    else {
        anyhow::bail!("invalid container inspection result");
    };
    let digest = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    ensure!(
        actual_name.strip_prefix('/') == Some(name),
        "unexpected container name"
    );
    ensure!(*owner == project, "container belongs to another project");
    ensure!(
        digest(container_id) && image_id.strip_prefix("sha256:").is_some_and(digest),
        "invalid container identity"
    );
    Ok(Some(Live {
        container_id: (*container_id).into(),
        image_id: (*image_id).into(),
        image: (*image).into(),
        status: (*status).into(),
        started_at: (*started_at).into(),
    }))
}
