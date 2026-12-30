//! Verify the live Compose project before acting on an installed container.
use crate::ops::bounded_output;
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use tokio::process::Command;

pub(super) fn name(instance: &str, advanced: &crate::catalog::ContainerAdvancedConfig) -> String {
    let name = advanced.container_name.trim();
    if name.is_empty() {
        format!("armilore-{instance}")
    } else {
        name.to_owned()
    }
}

#[derive(Serialize)]
pub(super) struct Live {
    pub(super) container_id: String,
    pub(super) image_id: String,
    pub(super) image: String,
    pub(super) status: String,
    pub(super) started_at: String,
}

// A failed inspect is not proof of absence. Verify both the name and the
// project before offering to replace a missing service.
pub(super) async fn inspect(name: &str, instance: &str) -> Result<Option<Live>> {
    ensure!(
        !name.is_empty()
            && !name.starts_with('-')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid container name"
    );
    let project = format!("armilore-{instance}");
    let mut command = Command::new("docker");
    command.args(["container","inspect","--format",
        r#"{{index .Config.Labels "com.docker.compose.project"}}|{{.Id}}|{{.Image}}|{{.Config.Image}}|{{.State.Status}}|{{.State.StartedAt}}"#, name]);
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
    let [owner, container_id, image_id, image, status, started_at] = columns.as_slice() else {
        anyhow::bail!("invalid container inspection result");
    };
    let digest = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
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
