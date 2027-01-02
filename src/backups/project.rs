//! A multi-part application backup is still one object for retention,
//! remote storage and digest verification. No loose volume backup records.
use super::{
    app_settings,
    archive::{self, Parts, PreparedDirectory, member},
    directory, jobs,
};
use crate::{
    catalog::project_backup::{Active, Attachment, Receipt, Redirect},
    docker::project_storage::{self, Storage},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tokio::task::spawn_blocking;
use uuid::Uuid;

pub(super) const PROJECT: &str = "project.tar.gz";
pub(super) const SIZES: &str = "volume-bytes.json";

pub(super) fn part(i: usize, volume: bool) -> String {
    if volume {
        format!("volume-{i}.tar")
    } else {
        format!("directory-{i}.tar.gz")
    }
}

// Always resume before hashing or uploading an independent project backup. A resume
// failure must still leave the verified local copy available for recovery.
pub(super) async fn copy(
    state: &AppState,
    mut source: std::sync::Arc<super::source::Source>,
    target_name: &str,
    dst: &Path,
    task: Option<i64>,
    plan: Option<Box<crate::catalog::project_backup::Plan>>,
) -> Result<(Option<String>, Option<String>)> {
    let Some(mut plan) = plan else {
        return Ok((
            copy_files(state, &source, target_name, dst, task).await?,
            None,
        ));
    };
    let Some(id) = task else {
        let locked = std::sync::Arc::get_mut(&mut source)
            .context("safety copy requires exclusive access")?;
        locked.cold_copy = true;
        locked.project = Some(plan.stopped_receipt(state).await?);
        return Ok((
            copy_files(state, &source, target_name, dst, None).await?,
            None,
        ));
    };
    use futures_util::FutureExt;
    let result = std::panic::AssertUnwindSafe(async {
        let locked =
            std::sync::Arc::get_mut(&mut source).context("backup requires exclusive access")?;
        locked.cold_copy = true;
        locked.project = Some(plan.stop_for_copy(state, id).await?);
        copy_files(state, &source, target_name, dst, task).await
    })
    .catch_unwind()
    .await
    .unwrap_or_else(|_| Err(anyhow::anyhow!("backup worker interrupted")));
    let resume = plan.resume(state, id).await;
    match (result, resume) {
        (Err(archive), Err(restart)) => {
            anyhow::bail!("backup failed: {archive:#}; could not resume application: {restart:#}")
        }
        (Err(error), _) => Err(error),
        (Ok(saved), status) => Ok((
            saved,
            status
                .err()
                .map(|e| format!("could not resume application: {e:#}")),
        )),
    }
}

async fn copy_files(
    state: &AppState,
    source: &std::sync::Arc<super::source::Source>,
    target_name: &str,
    dst: &Path,
    task: Option<i64>,
) -> Result<Option<String>> {
    if source.cold_copy {
        source.require_idle(state, target_name).await?;
    }
    let mut app_settings = None;
    if source.install_id() > 0 {
        app_settings = Some(app_settings::AppSettings::capture(
            &state.db,
            source,
            target_name,
        )?);
    }
    let src = &source.path;
    ensure!(src.is_dir(), "missing source directory {}", src.display());
    if let Some(receipt) = source
        .project
        .as_ref()
        .filter(|r| !r.storage.extras.is_empty())
    {
        archive(state, &receipt.storage, src, dst, task, None).await?;
    } else {
        let dst_c = dst.to_owned();
        let worker = std::sync::Arc::clone(source);
        tokio::task::spawn_blocking(move || archive::archive_directory(&worker.path, &dst_c, task))
            .await??;
    }
    if source.cold_copy
        && let Err(error) = source.require_idle(state, target_name).await
    {
        fs::remove_file(dst).context("could not remove an inconsistent application archive")?;
        return Err(error.context("application state changed while archiving"));
    }
    Ok(app_settings)
}

pub(super) async fn archive(
    state: &AppState,
    storage: &Storage,
    src: &Path,
    dst: &Path,
    task: Option<i64>,
    manifest: Option<Vec<u8>>,
) -> Result<()> {
    let parts = Parts::create(dst)?;
    if let Some(bytes) = manifest {
        fs::write(parts.0.join("compose.json"), bytes)?;
    }
    let project = parts.0.join(PROJECT);
    let root = src.to_owned();
    spawn_blocking(move || archive::archive_directory(&root, &project, task)).await??;
    let mut sizes = Vec::new();
    for (index, extra) in storage.extras.iter().enumerate() {
        let file = parts.0.join(part(index, extra.volume));
        if let Some(id) = task {
            jobs::append_stage(state, id, "archiving", &extra.source)?;
        }
        if extra.volume {
            let export = project_storage::export(&extra.source, &extra.revision, &file);
            let bytes = if let Some(id) = task {
                crate::tasks::DOCKER_TASK.scope(id, export).await?
            } else {
                export.await?
            };
            sizes.push(bytes);
        } else {
            let copy = state.clone();
            let path = extra.source.clone();
            let selection = directory::Selection {
                identity: extra.revision.clone(),
                rules: String::new(),
            };
            spawn_blocking(move || directory::backup(&copy, &path, &file, task, &selection))
                .await??;
            sizes.push(0);
        }
    }
    fs::write(parts.0.join(SIZES), serde_json::to_vec(&sizes)?)?;
    let out = dst.to_owned();
    spawn_blocking(move || {
        let result = archive::archive_contents(&parts.0, &out, task, "");
        drop(parts);
        result
    })
    .await?
}

pub(super) struct Prepared {
    pub directory: PreparedDirectory,
    parts: Option<PreparedDirectory>,
}

impl Prepared {
    pub(super) fn unpack(file: &Path, dest: &Path, bundle: bool) -> Result<Self> {
        let parts = bundle
            .then(|| archive::unpack_contents(file, dest))
            .transpose()?;
        let file = match &parts {
            Some(outer) => member(outer.staged_path(), PROJECT)?,
            None => file.to_owned(),
        };
        let directory = archive::unpack_directory(&file, dest)?;
        Ok(Self { directory, parts })
    }

    pub(super) fn compose_manifest(&self) -> Result<Vec<u8>> {
        let dir = self
            .parts
            .as_ref()
            .context("missing Compose components")?
            .staged_path();
        let file = member(dir, "compose.json")?;
        ensure!(
            file.metadata()?.len() <= 4 * 1024 * 1024,
            "invalid Compose backup index"
        );
        Ok(crate::ops::reader::bytes(file)?)
    }

    pub(super) async fn extract_sources(
        &self,
        storage: &Storage,
        sources: &[String],
    ) -> Result<Vec<(String, PathBuf, u64)>> {
        ensure!(
            storage.extras.len() == sources.len(),
            "backup component selection changed"
        );
        let parts = self
            .parts
            .as_ref()
            .context("missing application backup components")?
            .staged_path();
        let metadata = member(parts, SIZES)?;
        let extras = &storage.extras;
        ensure!(
            metadata.metadata()?.len() <= 22 * extras.len() as u64 + 2,
            "invalid volume size manifest"
        );
        let sizes: Vec<u64> = serde_json::from_slice(&crate::ops::reader::bytes(metadata)?)?;
        ensure!(
            sizes.len() == extras.len(),
            "application backup component count changed"
        );
        let root = self.directory.staged_path();
        let mut volumes = Vec::new();
        for (index, extra) in extras.iter().enumerate() {
            let file = member(parts, &part(index, extra.volume))?;
            let new = &sources[index];
            if extra.volume {
                volumes.push((new.clone(), file, sizes[index]));
            } else {
                let to = root.join(new);
                spawn_blocking(move || {
                    archive::unpack_contents(&file, &to)?.install(&to, None, || Ok(()))
                })
                .await??;
            }
        }
        Ok(volumes)
    }

    pub(super) async fn redirect(
        &self,
        receipt: &Receipt,
        instance: &str,
        record: i64,
        report: &impl Fn(&str, &str),
    ) -> Result<Redirect> {
        let root = self.directory.staged_path();
        let token = Uuid::new_v4().simple().to_string();
        let mut redirect = receipt.storage.redirect(root, instance, &token)?;
        let volumes = self
            .extract_sources(&receipt.storage, &redirect.sources)
            .await?;
        crate::ops::write_atomic(&root.join("docker-compose.yml"), redirect.yaml.as_bytes())?;
        receipt
            .check_compose(instance, root)
            .await
            .context("check restored Compose configuration before importing volumes")?;
        for (name, file, size) in volumes {
            report("applying", &name);
            let label = format!("app-{record}-{token}");
            let revision=project_storage::import(&name,&label,size,&file).await
                .with_context(||format!("could not verify new volume {name}, inspect volumes with prefix armilore-restore-{token}"))?;
            redirect.volumes.insert(name, revision);
        }
        Ok(redirect)
    }
}

pub(super) struct Install {
    pub source: std::sync::Arc<super::source::Source>,
    pub settings: Option<super::app_settings::AppSettings>,
    pub record: i64,
    pub active: Option<Active>,
    pub redirect: Option<Redirect>,
    pub before: Option<fs::Metadata>,
}

impl Install {
    pub(super) fn commit(
        mut self,
        state: &AppState,
        name: &str,
        dir: PreparedDirectory,
    ) -> Result<()> {
        let path = &self.source.path;
        if let Some(change) = &self.redirect {
            self.settings
                .as_mut()
                .context("missing application settings")?
                .use_compose(&change.yaml)?;
        }
        let switching = if let Some(active) = &self.active {
            let receipt = self
                .settings
                .as_ref()
                .and_then(|s| s.project.as_ref())
                .context("missing application receipt")?;
            Some((receipt, active))
        } else {
            None
        };
        let handle = tokio::runtime::Handle::current();
        let switch = crate::catalog::project_backup::Switch::default();
        dir.install_with_recovery(
            path,
            self.before.as_ref(),
            || {
                let activation = if let Some((receipt, active)) = switching {
                    let storage = handle.block_on(receipt.recreate(
                        name,
                        path,
                        Attachment::Restore(self.redirect.as_ref()),
                        active,
                        state,
                        &switch,
                    ))?;
                    Some((self.record, active, storage))
                } else {
                    None
                };
                if let Some(saved) = &self.settings {
                    saved.apply(&state.db, &self.source, name, activation)?;
                }
                Ok(())
            },
            || {
                if switch.requested()
                    && let Some((receipt, active)) = switching
                {
                    handle.block_on(receipt.recreate(
                        name,
                        path,
                        Attachment::Rollback,
                        active,
                        state,
                        &switch,
                    ))?;
                }
                Ok(())
            },
        )
    }
}
