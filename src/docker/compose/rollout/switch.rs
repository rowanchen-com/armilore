//! Docker tags can change outside the panel. Pull by the approved platform
//! digest, then re-check the local binding before touching the service.
use super::{Engine, Layout, ProjectDocument, Ticket, invoke, members};
use crate::docker::run;
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::path::Path;

fn ready(container: &Value) -> bool {
    let state = &container["State"];
    state["Status"] == "running"
        && state["Running"] == true
        && crate::docker::engine::healthy(container)
}

async fn tag(engine: &Engine, id: &str, reference: &str) -> Result<()> {
    run(&["image", "tag", id, reference], 20, 4096)
        .await
        .map_err(|_| anyhow::anyhow!("could not bind the service image tag"))?;
    ensure!(
        engine.image_id(reference).await?.as_deref() == Some(id),
        "service image tag changed"
    );
    Ok(())
}

impl Ticket {
    async fn ids(&self, file: &Path) -> Result<Vec<String>> {
        members::replica_ids(&self.project, &self.service, file).await
    }

    async fn check_instances(
        &self,
        engine: &Engine,
        ids: &[String],
        updated: bool,
    ) -> Result<Vec<String>> {
        ensure!(ids.len() == self.ids.len(), "service replica count changed");
        let mut started = Vec::with_capacity(ids.len());
        for id in ids {
            let item = engine.inspect(id).await?;
            let labels = &item["Config"]["Labels"];
            ensure!(
                ready(&item)
                    && labels["com.docker.compose.project"] == self.project
                    && labels["com.docker.compose.service"] == self.service,
                "all service replicas must be running and healthy"
            );
            started.push(
                item["State"]["StartedAt"]
                    .as_str()
                    .context("replica start time unavailable")?
                    .to_owned(),
            );
            let hash = &labels["com.docker.compose.config-hash"];
            if updated {
                ensure!(
                    hash.as_str() == Some(self.after_hash.as_str())
                        && item["Image"] == self.new_id
                        && self.proof.matches(&item),
                    "new service image or configuration not confirmed"
                );
            } else {
                ensure!(
                    hash.as_str() == Some(self.before_hash.as_str())
                        && item["Image"] == self.old_id
                        && item["Config"]["Image"] == self.image,
                    "replica images or configuration differ; review the project first"
                );
            }
        }
        Ok(started)
    }

    // A short-lived process without a health check can briefly be reported ready.
    // Check the same replicas after one shared window, including their start times.
    async fn confirm_running(&self, engine: &Engine, file: &Path, updated: bool) -> Result<()> {
        let ids = self.ids(file).await?;
        let started = self.check_instances(engine, &ids, updated).await?;
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        ensure!(
            self.ids(file).await? == ids
                && self.check_instances(engine, &ids, updated).await? == started,
            "service replicas changed or restarted during startup"
        );
        Ok(())
    }

    async fn check_document(
        &self,
        file: &Path,
        expected: &ProjectDocument,
        hash: &str,
    ) -> Result<()> {
        ensure!(
            ProjectDocument::load(file)? == *expected
                && expected
                    .service_hash(file, &self.project, &self.service)
                    .await?
                    == hash,
            "service configuration or environment changed; reopen the project"
        );
        Ok(())
    }

    pub(super) async fn verify_source(&self, engine: &Engine, file: &Path) -> Result<()> {
        self.check_document(file, &self.previous, &self.before_hash)
            .await?;
        ensure!(
            self.ids(file).await? == self.ids,
            "service replica identities changed"
        );
        self.check_instances(engine, &self.ids, false).await?;
        ensure!(
            engine.image_id(&self.image).await?.as_deref() == Some(self.original_binding.as_str())
                && engine.image_id(&self.old_id).await?.as_deref() == Some(self.old_id.as_str()),
            "the local source image or tag changed; review local images first"
        );
        Ok(())
    }

    pub(super) async fn pull(&mut self, engine: &Engine) -> Result<()> {
        let pinned = self.proof.pinned(&self.target);
        run(&["image", "pull", &pinned], 480, 128 * 1024)
            .await
            .map_err(|_| {
                anyhow::anyhow!(
                    "could not pull the approved manifest; check registry access and platform"
                )
            })?;
        // Classic stores use the config ID, newer image stores can use the manifest ID.
        let id = engine
            .image_id(&pinned)
            .await?
            .context("pulled manifest unavailable on this node")?;
        ensure!(
            self.proof.matches_id(&id)
                && (self.original_binding == self.old_id || self.original_binding == id),
            "pulled image does not match the approved digest"
        );
        self.new_id = id;
        Ok(())
    }

    async fn up(&self, file: &Path) -> Result<()> {
        let scale = format!("{}={}", self.service, self.ids.len());
        invoke(
            file,
            &file.with_file_name(".env"),
            &self.project,
            &[
                "up",
                "-d",
                "--no-deps",
                "--no-build",
                "--pull",
                "never",
                "--scale",
                &scale,
                "--wait",
                "--wait-timeout",
                "120",
                &self.service,
            ],
        )
        .await?;
        Ok(())
    }

    pub(super) async fn deploy(
        &mut self,
        layout: &Layout,
        engine: &Engine,
        file: &Path,
    ) -> Result<()> {
        let next = self.next()?;
        let existing = engine.image_id(&self.target).await?;
        if existing.as_deref() != Some(self.new_id.as_str()) {
            ensure!(
                if self.target == self.image {
                    existing.as_deref() == Some(self.old_id.as_str())
                } else {
                    existing.is_none()
                },
                "a different local image already uses the requested tag"
            );
            tag(engine, &self.new_id, &self.target).await?;
        }
        if self.previous != next {
            self.previous.replace(file, &next)?;
        }
        self.check_document(file, &next, &self.after_hash).await?;
        ensure!(
            self.ids(file).await? == self.ids,
            "service replicas changed during update"
        );
        ensure!(
            engine.image_id(&self.target).await?.as_deref() == Some(self.new_id.as_str()),
            "target tag changed before deployment"
        );
        self.check_instances(engine, &self.ids, false).await?;
        self.begin_switch(layout)?;
        self.up(file).await?;
        self.check_document(file, &next, &self.after_hash).await?;
        self.confirm_running(engine, file, true).await
    }

    pub(super) async fn restore(&self, engine: &Engine, file: &Path) -> Result<()> {
        let current = ProjectDocument::load(file)?;
        ensure!(
            current == self.previous || current == self.next()?,
            "project edited externally; automatic restore stopped"
        );
        ensure!(
            self.previous
                .service_hash(file, &self.project, &self.service)
                .await?
                == self.before_hash,
            "resolved service environment changed during deployment"
        );
        let ids = self.ids(file).await?;
        ensure!(
            ids.len() <= self.ids.len(),
            "new service replicas found; check the project first"
        );
        let mut must_restart = ids.len() != self.ids.len();
        for id in &ids {
            let item = engine.inspect(id).await?;
            let hash = &item["Config"]["Labels"]["com.docker.compose.config-hash"];
            must_restart |= item["Image"] != self.old_id
                || hash.as_str() != Some(self.before_hash.as_str())
                || !ready(&item);
            ensure!(
                (hash.as_str() == Some(self.before_hash.as_str()) && item["Image"] == self.old_id)
                    || (hash.as_str() == Some(self.after_hash.as_str())
                        && item["Image"] == self.new_id),
                "unrecognized service replica; automatic restore stopped"
            );
        }
        let binding = engine.image_id(&self.image).await?;
        if binding.as_deref() != Some(self.old_id.as_str()) {
            ensure!(
                self.target == self.image && binding.as_deref() == Some(self.new_id.as_str()),
                "source tag changed outside the update"
            );
            tag(engine, &self.old_id, &self.image).await?;
        }
        if current != self.previous {
            current.replace(file, &self.previous)?;
        }
        self.check_document(file, &self.previous, &self.before_hash)
            .await?;
        if must_restart {
            ensure!(
                self.switching,
                "replicas changed before deployment; review their state manually"
            );
            ensure!(
                self.ids(file).await? == ids,
                "service replicas changed during recovery"
            );
            self.up(file).await?;
            self.confirm_running(engine, file, false).await?;
        } else {
            self.check_instances(engine, &self.ids(file).await?, false)
                .await?;
        }
        if self.original_binding != self.old_id {
            ensure!(
                engine.image_id(&self.image).await?.as_deref() == Some(self.old_id.as_str()),
                "shared tag changed during recovery"
            );
            tag(engine, &self.original_binding, &self.image).await?;
        }
        Ok(())
    }
}
