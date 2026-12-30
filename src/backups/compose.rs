//! Full backups of managed Compose projects. A backup owns one ledger
//! entry for the source tree, configuration, named volumes and bind data.
use super::{BackupSource, BackupTask, create_locked, jobs, project};
use crate::{
    docker::{
        compose_backup::{self, Manifest},
        project_storage,
    },
    ops,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use futures_util::FutureExt;
use serde_json::{Value, json};
use std::path::Path;
use tokio::task::spawn_blocking;

pub(crate) fn check_directory(state: &AppState, root: &Path) -> Result<String> {
    let backup = state.layout.backup_dir.canonicalize()?;
    ensure!(
        !root.starts_with(&backup) && !backup.starts_with(root),
        "separate project and backup directories"
    );
    crate::ops::mounts::verify(root, false, &[backup])?;
    super::directory::identity(&root.symlink_metadata()?)
}

pub(crate) async fn preview(state: &AppState, name: &str) -> Result<Value> {
    let plan = {
        let _guard = ops::lock_resource("docker").await;
        compose_backup::review(state, name).await?
    };
    let data = plan.manifest;
    let (bytes, space) = data.storage.estimate(state, &data.root, true).await?;
    let members = data
        .members
        .iter()
        .map(|m| json!({"service":m.service,"name":m.name,"status":m.status}))
        .collect::<Vec<_>>();
    Ok(
        json!({"name":name,"directory":data.root,"revision":plan.revision,
        "project_revision":plan.policy,"bytes":bytes,"space":space,
        "members":members,"binds":data.storage.binds,"extras":data.storage.extras}),
    )
}

pub(crate) async fn create(
    state: &AppState,
    name: &str,
    storage: i64,
    task: i64,
    revision: &str,
    scheduled: bool,
) -> Result<Value> {
    ensure!(
        !revision.is_empty(),
        "review the Compose project before backup"
    );
    create_locked(
        state,
        "compose",
        name,
        storage,
        "",
        Some(BackupTask::Single(task)),
        Some(BackupSource::Compose {
            revision: revision.to_owned(),
            scheduled,
        }),
    )
    .await
}

pub(super) struct Copy {
    pub directory: String,
    pub policy: String,
    pub resume_error: Option<String>,
}

pub(super) async fn copy(
    state: &AppState,
    name: &str,
    path: &Path,
    task: i64,
    revision: &str,
    scheduled: bool,
) -> Result<Copy> {
    let _docker = ops::lock_resource("docker").await;
    jobs::append_stage(state, task, "checking", name)?;
    let plan = compose_backup::review(state, name).await?;
    let expected = if scheduled {
        &plan.policy
    } else {
        &plan.revision
    };
    ensure!(
        expected == revision,
        "project, services or storage changed; review the backup again"
    );
    let data = &plan.manifest;
    let bytes = serde_json::to_vec(data)?;
    ensure!(
        bytes.len() <= 4 * 1024 * 1024,
        "Compose backup index too large"
    );
    let (_, space) = data.storage.estimate(state, &data.root, true).await?;
    ensure!(
        space.sufficient,
        "insufficient space for the Compose backup"
    );
    let mut pending = plan.pending(task);
    let archive = std::panic::AssertUnwindSafe(async {
        plan.pause(state, &mut pending).await?;
        jobs::append_stage(state, task, "archiving", name)?;
        project::archive(
            state,
            &data.storage,
            &data.root,
            path,
            Some(task),
            Some(bytes),
        )
        .await?;
        if let Err(error) = plan.confirm(state, true).await {
            std::fs::remove_file(path).context("cannot remove inconsistent archive")?;
            return Err(error.context("project changed during backup"));
        }
        Ok::<(), anyhow::Error>(())
    })
    .catch_unwind()
    .await
    .unwrap_or_else(|_| Err(anyhow::anyhow!("Compose backup interrupted")));
    let resumed = pending.finish(state).await;
    if let Err(err) = archive {
        if let Err(restart) = resumed {
            anyhow::bail!("backup failed: {err:#}; restart failed: {restart:#}");
        }
        return Err(err);
    }
    let _ = jobs::append_stage(state, task, "verifying", name);
    Ok(Copy {
        directory: data.root.to_string_lossy().into_owned(),
        policy: plan.policy,
        resume_error: resumed
            .err()
            .map(|e| format!("could not resume all replicas: {e:#}")),
    })
}

// Always restore beside the original, never overwrite a live Compose project.
// Only publish the project after Compose and Docker agree on every new source.
pub(super) async fn restore(
    state: &AppState,
    record: i64,
    original: &str,
    target: &str,
    path: &Path,
    report: &(impl Fn(&str, &str) + Sync),
) -> Result<()> {
    let _docker = ops::lock_resource("docker").await;
    ensure!(
        target != original && crate::docker::project_name(original),
        "choose a new Compose name"
    );
    let destination = compose_backup::destination(state, target).await?;
    let base = destination
        .parent()
        .context("invalid Compose destination")?;
    std::fs::create_dir_all(base)?;
    ensure!(base.canonicalize()? == base, "invalid Compose parent");
    let file = path.to_owned();
    let old = base.join(original);
    report("unpacking", target);
    let (prepared, manifest) = spawn_blocking(move || {
        let archive = project::Prepared::unpack(&file, &old, true)?;
        let manifest: Manifest = serde_json::from_slice(&archive.compose_manifest()?)?;
        Ok::<_, anyhow::Error>((archive, manifest))
    })
    .await??;
    ensure!(manifest.name == original, "Compose backup source changed");
    let token = uuid::Uuid::new_v4().simple().to_string();
    let sources = manifest.sources(&token);
    let volumes = prepared
        .extract_sources(&manifest.storage, &sources)
        .await?;
    manifest
        .relocate(prepared.directory.staged_path(), target, &sources)
        .await?;
    let mut created = Vec::new();
    for (name, archive, size) in volumes {
        report("applying", &name);
        let label = format!("compose-{record}-{token}");
        let revision = project_storage::import(&name, &label, size, &archive)
            .await
            .with_context(|| {
                format!("restore incomplete; inspect volumes with prefix armilore-restore-{token}")
            })?;
        created.push((name, revision));
    }
    for (name, revision) in created {
        ensure!(
            project_storage::revision(&name).await? == revision,
            "restored volume changed: {name}"
        );
    }
    ensure!(
        compose_backup::destination(state, target).await? == destination,
        "Compose destination changed"
    );
    report("applying", target);
    spawn_blocking(move || prepared.directory.install(&destination, None, || Ok(()))).await??;
    Ok(())
}
