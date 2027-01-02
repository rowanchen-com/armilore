//! Rebuild against the reviewed deployment. Replacing a pinned image requires
//! an explicit release change. A missing container can be recreated from disk.
use super::container::inspect;
use crate::{catalog::instances::snapshots, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Serialize)]
pub(crate) struct Plan {
    pub revision: String,
    pub container: String,
    pub tag: String,
    #[serde(skip)]
    expected_tag: String,
    pub image_id: Option<String>,
    pub container_id: Option<String>,
    pub state: String,
    pub external: bool,
    pub pinned: bool,
}

pub(crate) async fn review(state: &AppState, id: i64) -> Result<Plan> {
    let copy = state.clone();
    let (instance, container, tag, expected_tag, view) = tokio::task::spawn_blocking(move || {
        let cfg = snapshots::config(&copy, id)?;
        let recipe = copy
            .catalog
            .installed_package(&cfg.id, &cfg.deployment, id)?;
        recipe.check_compatibility()?;
        cfg.advanced.runtime_overlay(
            &copy,
            &recipe.capabilities,
            &cfg.instance_name,
            &cfg.params,
        )?;
        ensure!(
            recipe.actions.iter().any(|a| a.id == "rebuild"),
            "rebuild is not supported by this installation"
        );
        let view = snapshots::compose_view(&copy, &cfg)?;
        let tag = cfg
            .params
            .get("tag")
            .filter(|v| !v.is_empty())
            .context("missing saved image tag")?
            .clone();
        let container = super::container::name(&cfg.instance_name, &cfg.advanced);
        ensure!(
            view.image_tag.as_ref() == Some(&tag),
            "image tag differs from saved settings"
        );
        let dir = copy.catalog.management_dir(&cfg.id, id)?;
        let expected_tag =
            crate::catalog::releases::Release::read(&dir, &cfg.version)?.deployment_tag(&tag)?;
        Ok::<_, anyhow::Error>((cfg.instance_name, container, tag, expected_tag, view))
    })
    .await??;
    let live = inspect(&container, &instance).await?;
    if let Some(current) = &live {
        ensure!(
            current
                .image
                .rsplit_once(':')
                .is_some_and(|(_, v)| v == expected_tag),
            "container image differs from the installation"
        );
    }
    let revision = hex::encode(Sha256::digest(serde_json::to_vec(&(
        &view.revision,
        &live,
    ))?));
    Ok(Plan {
        revision,
        container,
        tag,
        expected_tag,
        pinned: view.pinned,
        external: view.external.is_some(),
        state: live
            .as_ref()
            .map_or("absent", |l| l.status.as_str())
            .to_owned(),
        container_id: live.as_ref().map(|l| l.container_id.clone()),
        image_id: live.map(|l| l.image_id),
    })
}

pub(crate) async fn verify(
    state: &AppState,
    id: i64,
    revision: &str,
    pull: bool,
    release: Option<&str>,
) -> Result<Plan> {
    let plan = review(state, id).await?;
    ensure!(
        plan.revision == revision,
        "container or configuration changed, review the deployment again"
    );
    ensure!(
        !plan.external,
        "review external Compose changes in application settings before rebuilding"
    );
    if let Some(target) = release {
        ensure!(
            pull && target != plan.tag && plan.container_id.is_some(),
            "a release rebuild needs a deployed container, a new release and an image pull"
        );
    } else {
        ensure!(
            !pull || !plan.pinned,
            "a pinned image requires a release change"
        );
    }
    ensure!(
        matches!(
            plan.state.as_str(),
            "running" | "created" | "exited" | "absent"
        ),
        "cannot rebuild the container in its current state"
    );
    Ok(plan)
}

impl Plan {
    pub(in crate::catalog) fn expect_release(
        &mut self,
        dir: &std::path::Path,
        target: &str,
    ) -> Result<()> {
        self.expected_tag =
            crate::catalog::releases::Release::read(dir, target)?.deployment_tag(target)?;
        Ok(())
    }
}

/// Return true only if the rebuild replaced an existing image. An ordinary
/// rebuild must not displace the last known rollback target.
pub(in crate::catalog) async fn check_result(
    instance: &str,
    plan: &Plan,
    pull: bool,
) -> Result<bool> {
    let after = inspect(&plan.container, instance)
        .await?
        .context("container missing after rebuild")?;
    ensure!(
        plan.container_id.as_ref() != Some(&after.container_id),
        "container was not recreated"
    );
    ensure!(
        after.status == "running"
            && after
                .image
                .rsplit_once(':')
                .is_some_and(|(_, tag)| tag == plan.expected_tag),
        "unexpected service after rebuild"
    );
    let changed = plan
        .image_id
        .as_ref()
        .is_some_and(|id| id != &after.image_id);
    ensure!(pull || !changed, "rebuild replaced the local image");
    Ok(changed)
}
