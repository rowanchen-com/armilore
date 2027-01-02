//! Offline backups for installed Compose projects. The caller holds the
//! installation and Docker locks while capturing and resuming the service.
mod receipt;
mod redirect;
mod resume;
use super::container::{Live, inspect};
use crate::{
    catalog::{InstalledAppConfig, instances::snapshots},
    docker::project_storage::{self, Extra, Storage},
    ops::bounded_output,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
pub(crate) use receipt::{Active, Receipt};
pub(crate) use redirect::{Attachment, Redirect, Switch};
pub(crate) use resume::resume_interrupted;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::process::Command;

async fn coverage(state: &AppState, instance: &str, id: &str, root: &Path) -> Result<Storage> {
    let root = root.canonicalize()?;
    let layout = &state.layout;
    let shared = [
        crate::catalog::web::shared_site_dir(state)?,
        layout.site_cert_dir.clone(),
        crate::config::acme_webroot(&layout.root),
        layout.docker_dir.join("sites-runtime/auth"),
        layout.docker_dir.join("sites-runtime/cache"),
        layout.docker_dir.join("run/php"),
        layout.docker_dir.join("run/php").join(instance),
    ];
    let (private, shared) = project_storage::mounts(instance, id, &root, &shared).await?;
    let mut storage = Storage::collect(state, root, private).await?;
    storage.mounts.extend(shared);
    storage.mounts.sort_by(|a, b| a.target.cmp(&b.target));
    Ok(storage)
}

#[derive(Serialize)]
pub(crate) struct Preview {
    revision: String,
    project_revision: String,
    directory: PathBuf,
    container: String,
    running: bool,
    binds: Vec<PathBuf>,
    extras: Vec<Extra>,
    bytes: u64,
    image_id: String,
    tag: String,
    space: crate::ops::ArchiveSpace,
}

pub(crate) struct Plan {
    pub revision: String,
    pub project_revision: String,
    directory: PathBuf,
    container: String,
    running: bool,
    storage: Storage,
    pub(crate) cfg: InstalledAppConfig,
    pub(in crate::catalog) recipe: String,
    original: Live,
    image_tag: String,
    files: String,
    stopping: bool,
}

pub(crate) async fn review(state: &AppState, id: i64) -> Result<Plan> {
    inspect_project(state, id, true).await
}

pub(crate) async fn independent(state: &AppState, id: i64) -> Result<Plan> {
    inspect_project(state, id, false).await
}

async fn inspect_project(state: &AppState, id: i64, upgrade: bool) -> Result<Plan> {
    let copy = state.clone();
    let (cfg, directory, files, recipe, image_tag) = tokio::task::spawn_blocking(move || {
        let cfg = snapshots::config(&copy, id)?;
        ensure!(
            cfg.deployment == "container",
            "expected a managed container"
        );
        let key: String = copy.db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT bundle_digest FROM app_installs WHERE id=?1",
                [id],
                |row| row.get(0),
            )?)
        })?;
        let dir = copy.catalog.verified_dir(&cfg.id, &key)?;
        let recipe = if upgrade {
            let package = copy.catalog.package_for_upgrade(&cfg)?;
            ensure!(
                package
                    .capabilities
                    .iter()
                    .any(|cap| cap == "container.upgrade_backup"),
                "sync the app store to enable offline backups"
            );
            crate::catalog::bundles::digest_tree(copy.catalog.catalog_dir(), &cfg.id, None)?
        } else {
            key
        };
        let view = snapshots::compose_view(&copy, &cfg)?;
        ensure!(
            view.external.is_none()
                && view.image_tag.is_some()
                && view.image_tag.as_ref() == cfg.params.get("tag"),
            "review the active deployment settings before backup"
        );
        let directory = snapshots::compose_dir(&copy, &cfg)?;
        crate::backups::check_project_source(&copy, &cfg)?;
        let image_tag = crate::catalog::releases::Release::read(&dir, &cfg.version)?
            .deployment_tag(&cfg.params["tag"])?;
        Ok::<_, anyhow::Error>((cfg, directory, view.revision, recipe, image_tag))
    })
    .await??;
    let container = super::container::name(&cfg.instance_name, &cfg.advanced);
    let original = inspect(&container, &cfg.instance_name)
        .await?
        .context("managed container not found")?;
    ensure!(
        matches!(original.status.as_str(), "running" | "created" | "exited"),
        "resume or stop the application before backup"
    );
    ensure!(
        original
            .image
            .rsplit_once(':')
            .is_some_and(|(_, tag)| image_tag == tag),
        "container image differs from the installed tag"
    );
    let digest = original
        .image_id
        .strip_prefix("sha256:")
        .context("invalid image ID")?;
    Receipt::pinned_override(
        &directory,
        &container,
        &cfg.instance_name,
        &format!("armilore-restore/{digest}:{image_tag}"),
    )?;
    let storage = coverage(
        state,
        &cfg.instance_name,
        &original.container_id,
        &directory,
    )
    .await?;
    if !storage.extras.is_empty() {
        storage.redirect(&directory, &cfg.instance_name, "preview")?;
    }
    // File sizes can grow; bind the review to identity, settings and storage instead.
    let revision = hex::encode(Sha256::digest(serde_json::to_vec(&(
        &files, &original, &storage, &recipe,
    ))?));
    // A timer survives normal restarts but must not silently start copying
    // another deployment, directory or volume to its configured destination.
    let project_revision = hex::encode(Sha256::digest(serde_json::to_vec(&(
        id,
        cfg.installed_at,
        &directory,
        &files,
        &storage,
        &recipe,
        &original.image_id,
    ))?));
    Ok(Plan {
        revision,
        project_revision,
        directory,
        container,
        running: original.status == "running",
        storage,
        cfg,
        original,
        image_tag,
        files,
        recipe,
        stopping: false,
    })
}

impl Plan {
    async fn check_space(&self, state: &AppState) -> Result<()> {
        let (_, space) = self.storage.estimate(state, &self.directory, false).await?;
        ensure!(
            space.sufficient,
            "insufficient space for the application archive"
        );
        Ok(())
    }

    pub(crate) async fn preview(self, state: &AppState) -> Result<Preview> {
        let (bytes, space) = self.storage.estimate(state, &self.directory, false).await?;
        Ok(Preview {
            image_id: self.original.image_id,
            tag: self.image_tag,
            space,
            revision: self.revision,
            project_revision: self.project_revision,
            directory: self.directory,
            container: self.container,
            running: self.running,
            binds: self.storage.binds,
            extras: self.storage.extras,
            bytes,
        })
    }

    async fn current(&self) -> Result<Live> {
        inspect(&self.container, &self.cfg.instance_name)
            .await?
            .context("managed container missing")
    }

    pub(in crate::catalog) fn observed(&self, state: &AppState, status: &str) -> Result<()> {
        state.db.with_conn(|c| {
            let changed = c.execute(
                "UPDATE app_installs SET service_status=?1,last_probed_at=unixepoch()
                  WHERE id=?2 AND name=?3 AND installed_at=?4 AND version=?5",
                rusqlite::params![
                    status,
                    self.cfg.install_id,
                    self.cfg.instance_name,
                    self.cfg.installed_at,
                    self.cfg.version
                ],
            )?;
            ensure!(
                changed == 1,
                "application changed while updating service status"
            );
            Ok(())
        })
    }

    // A recovery copy is taken inside the restore lock. Never stop or
    // restart an application on this path, even if its state just changed.
    pub(crate) async fn stopped_receipt(&self, state: &AppState) -> Result<Receipt> {
        ensure!(
            !self.running,
            "application started while preparing the safety copy"
        );
        self.check_space(state).await?;
        Ok(Receipt::from(self))
    }

    pub(crate) async fn stop_for_copy(&mut self, state: &AppState, task: i64) -> Result<Receipt> {
        self.pause(state, task, true).await
    }

    async fn pause(&mut self, state: &AppState, task: i64, independent: bool) -> Result<Receipt> {
        crate::backups::jobs::append_stage(state, task, "checking", "")?;
        self.check_space(state).await?;
        let receipt = Receipt::from(&*self);
        receipt
            .verify_source(
                state,
                self.cfg.install_id,
                &self.cfg.instance_name,
                &self.directory,
                &self.original.status,
            )
            .await?;
        let id = &self.original.container_id;
        if self.running {
            crate::backups::jobs::append_stage(state, task, "stopping", "")?;
            if independent {
                resume::arm(state, self, task)?;
            }
            self.stopping = true;
            let mut stop = Command::new("docker");
            stop.args(["container", "stop", "--time", "90", id]);
            bounded_output(&mut stop, 105)
                .await
                .context("could not stop the application for backup")?;
            let mut exit = Command::new("docker");
            exit.args([
                "container",
                "inspect",
                "--format",
                "{{.State.ExitCode}}",
                id,
            ]);
            ensure!(
                bounded_output(&mut exit, 8).await? != "137",
                "forced shutdown; verify application data before retrying"
            );
        }
        self.observed(state, "stopped")?;
        crate::backups::jobs::append_stage(state, task, "archiving", "")?;
        Ok(receipt)
    }

    pub(crate) async fn resume(&self, state: &AppState, task: i64) -> Result<()> {
        if self.stopping {
            let _ = crate::backups::jobs::append_stage(state, task, "resuming", &self.container);
            let result = self.recover(state, false).await;
            if let Err(err) = resume::forget(state, task) {
                tracing::error!("clear backup recovery for task #{task}: {err:#}");
            }
            if let Err(err) = result {
                let _ = crate::backups::jobs::append_stage(
                    state,
                    task,
                    "resume_failed",
                    &self.container,
                );
                return Err(err);
            }
            if let Err(err) = self.observed(state, "running") {
                tracing::warn!(
                    "could not refresh the service status after backup #{task}: {err:#}"
                );
            }
            let _ = crate::backups::jobs::append_stage(state, task, "resumed", &self.container);
        }
        Ok(())
    }

    pub(in crate::catalog) async fn capture(
        &mut self,
        state: &AppState,
        task: i64,
        action: &mut crate::catalog::actions::PreparedAction,
    ) -> Result<i64> {
        // Backup jobs take the backup lock before the app lock. Do not wait
        // for them here while holding the deployment locks.
        let _backup =
            crate::ops::try_lock_resource("backup").context("another backup is running")?;
        let receipt = self.pause(state, task, false).await?;
        let id = &self.original.container_id;
        let record =
            crate::backups::backup_before_upgrade(state, &self.cfg, task, receipt.clone()).await?;
        receipt
            .verify_source(
                state,
                self.cfg.install_id,
                &self.cfg.instance_name,
                &self.directory,
                &receipt.stopped_state,
            )
            .await?;
        crate::backups::jobs::append_stage(state, task, "ready", &format!("#{record}"))?;
        action
            .env
            .insert("ARMILORE_UPGRADE_CONTAINER".into(), id.clone());
        action.env.insert(
            "ARMILORE_UPGRADE_STARTED".into(),
            self.original.started_at.clone(),
        );
        Ok(record)
    }

    /// The shell recovers a replaced container. If preparation failed before
    /// replacement, resume only the exact container stopped by this worker.
    pub(in crate::catalog) async fn recover(
        &self,
        state: &AppState,
        stopped: bool,
    ) -> Result<bool> {
        if stopped {
            let live = self.current().await?;
            ensure!(
                live.image_id == self.original.image_id
                    && matches!(live.status.as_str(), "created" | "exited")
                    && coverage(
                        state,
                        &self.cfg.instance_name,
                        &live.container_id,
                        &self.directory
                    )
                    .await?
                        == self.storage,
                "could not confirm recovery of the stopped application"
            );
            return Ok(false);
        }
        if !self.stopping {
            return Ok(false);
        }
        let mut live = self.current().await?;
        if live.container_id == self.original.container_id && live.status == "exited" {
            ensure!(
                live.started_at == self.original.started_at
                    && live.image_id == self.original.image_id,
                "original deployment changed during downtime"
            );
            let mut start = Command::new("docker");
            start.args(["container", "start", &live.container_id]);
            bounded_output(&mut start, 45)
                .await
                .context("could not resume the original container")?;
            live = self.current().await?;
        }
        ensure!(
            live.container_id == self.original.container_id
                && live.image_id == self.original.image_id
                && live.status == "running",
            "could not confirm the original application is running"
        );
        Ok(true)
    }
}
