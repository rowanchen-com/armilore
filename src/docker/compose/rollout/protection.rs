//! Recovery can outlive an interrupted Docker process. Protect both old and
//! newly created replicas, including images that temporarily have zero users.
use super::{Engine, Layout, Ticket, journal};
use anyhow::{Result, ensure};
use serde_json::{Value, json};

impl Ticket {
    fn protects_image(&self, id: &str) -> bool {
        self.old_id == id || self.new_id == id
    }

    fn protects_container(&self, id: &str, project: &Value, service: &Value) -> bool {
        self.ids.iter().any(|s| s == id)
            || (project.as_str() == Some(self.project.as_str())
                && service.as_str() == Some(self.service.as_str()))
    }
}

pub(in crate::docker) fn annotate(
    layout: &Layout,
    kind: &str,
    rows: &mut Vec<Value>,
) -> Result<()> {
    if !matches!(kind, "containers" | "compose" | "images") {
        return Ok(());
    }
    let pending = journal::pending(layout)?;
    if pending.is_empty() {
        return Ok(());
    }
    // Keep the checkpoint discoverable even when the project directory and
    // all replicas were removed outside Armilore. Never claim ownership.
    if kind == "compose" {
        for ticket in &pending {
            if !rows.iter().any(|row| row["Name"] == ticket.project) {
                rows.push(json!({"Name":ticket.project,"Managed":false,"Deployed":false,"Status":"offline"}));
            }
        }
    }
    for row in rows {
        let id = row["ID"].as_str().unwrap_or_default();
        let protected = pending.iter().any(|ticket| match kind {
            "containers" => {
                ticket.protects_container(id, &row["ComposeProject"], &row["ComposeService"])
            }
            "compose" => row["Name"] == ticket.project,
            "images" => ticket.protects_image(id),
            _ => false,
        });
        if protected {
            row["Protected"] = json!(true);
            if kind == "images" {
                row["Dangling"] = json!(false);
            }
        }
    }
    Ok(())
}

pub(in crate::docker) async fn container(layout: &Layout, target: &str) -> Result<()> {
    let pending = journal::pending(layout)?;
    if pending.is_empty() {
        return Ok(());
    }
    let item = Engine::connect().await?.inspect(target).await?;
    let labels = &item["Config"]["Labels"];
    ensure!(
        !pending.iter().any(|t| t.protects_container(
            item["Id"].as_str().unwrap_or_default(),
            &labels["com.docker.compose.project"],
            &labels["com.docker.compose.service"]
        )),
        "resolve the interrupted Compose service update first"
    );
    Ok(())
}

pub(in crate::docker) async fn image(layout: &Layout, target: &str) -> Result<()> {
    let pending = journal::pending(layout)?;
    if pending.is_empty() {
        return Ok(());
    }
    let id = Engine::connect().await?.image_id(target).await?;
    ensure!(
        !pending.iter().any(|t| t.image == target
            || t.target == target
            || id.as_deref().is_some_and(|id| t.protects_image(id))),
        "image reserved for Compose recovery"
    );
    Ok(())
}

pub(in crate::docker) fn prune(layout: &Layout, ids: &[String]) -> Result<()> {
    ensure!(
        !journal::pending(layout)?
            .iter()
            .any(|ticket| ids.iter().any(|id| ticket.protects_image(id))),
        "image reserved for Compose recovery"
    );
    Ok(())
}
