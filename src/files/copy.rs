//! Same-device moves to an unused name are a single rename. Copies, moves
//! across devices and reviewed replacements use a private staging area.
mod inventory;
mod job;
use super::{
    RevisionConflict, WRITER, clean_path_str, identity,
    recovery::Replacement,
    resolve_mutation, resumable, roots,
    staging::{
        Folder, Published, Staging, copy_regular_with_progress, ensure_absent,
        preserve_permissions, replaceable,
    },
};
use crate::{
    ops::{self, rename_exclusive},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use inventory::{Inventory, Step};
use job::Monitor;
pub(super) use job::enqueue;
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::MutexGuard,
};

pub(super) struct Item {
    source: PathBuf,
    target: PathBuf,
    revision: String,
    parent: String,
    replacement: Option<String>,
}

impl Item {
    pub(super) fn new(
        source: PathBuf,
        target: PathBuf,
        revision: String,
        replacement: Option<String>,
    ) -> Result<Self> {
        ensure!(
            !target.starts_with(&source),
            "cannot copy or move a folder inside itself"
        );
        let dir = target.parent().context("missing destination parent")?;
        let parent = identity(&dir.symlink_metadata()?);
        Ok(Self {
            source,
            target,
            revision,
            parent,
            replacement,
        })
    }

    fn reviewed_file(&self, revision: &str) -> Result<fs::Metadata> {
        let current = self.target.symlink_metadata()?;
        let source = self.source.symlink_metadata()?;
        ensure!(
            source.is_file()
                && replaceable(&current)
                && identity(&source) != identity(&current)
                && ops::file_revision(&current)? == revision,
            RevisionConflict
        );
        Ok(current)
    }

    // Recovery and synchronous edits already own WRITER. A background job
    // acquires it only at the two points that depend on visible paths.
    fn check(&self, state: Option<&AppState>) -> Result<Option<MutexGuard<'static, ()>>> {
        let guard = if let Some(state) = state {
            let lock = WRITER
                .lock()
                .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
            ensure!(
                resolve_mutation(state, &clean_path_str(&self.source), false)? == self.source
                    && resolve_mutation(state, &clean_path_str(&self.target), true)? == self.target,
                RevisionConflict
            );
            if self.source.is_dir() {
                resumable::ensure_idle_subtree(state, &self.source)?;
            }
            Some(lock)
        } else {
            None
        };
        let dir = self.target.parent().context("missing destination parent")?;
        ensure!(
            identity(&dir.symlink_metadata()?) == self.parent
                && ops::file_revision(&self.source.symlink_metadata()?)? == self.revision,
            RevisionConflict
        );
        if let Some(revision) = &self.replacement {
            self.reviewed_file(revision)?;
        } else {
            ensure_absent(&self.target)?;
        }
        Ok(guard)
    }

    fn execute(
        &self,
        moving: bool,
        state: Option<&AppState>,
        recovery_bin: Option<&Path>,
        monitor: &mut Monitor<'_>,
    ) -> Result<()> {
        let guard = self.check(state)?;
        if self.source.is_dir() {
            ops::mounts::verify(&self.source, !moving, std::slice::from_ref(&self.target))?;
        }
        let dir = self.target.parent().context("missing destination parent")?;
        let parent = Folder::open(dir)?;
        ensure!(identity(&parent.meta) == self.parent, RevisionConflict);
        let target = parent
            .path
            .join(self.target.file_name().context("missing target name")?);
        monitor.check()?;
        if moving && self.replacement.is_none() {
            match rename_exclusive(&self.source, &target) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {}
                Err(e) => return Err(e.into()),
            }
        }

        let mut stage = Staging::new(&parent.path)?;
        let folder = Folder::open(stage.path())?;
        drop(guard);
        let payload = folder.path.join("payload");
        let mut inventory = Inventory::scan(&self.source, &folder.path, monitor)?;
        let mut copied = 0u64;
        let mut entries = 0u64;
        let (total, bytes) = (inventory.entries, inventory.bytes);
        monitor.copying(Path::new(""), entries, total, copied, bytes)?;
        inventory.replay(&self.source, false, |step, path, relative, meta| {
            monitor.check()?;
            let dst = if relative.as_os_str().is_empty() {
                payload.clone()
            } else {
                payload.join(relative)
            };
            match step {
                Step::Enter => return Ok(fs::create_dir(&dst)?),
                Step::File => {
                    copy_regular_with_progress(
                        path,
                        &dst,
                        meta,
                        Some(&mut |n| monitor.copying(relative, entries, total, copied + n, bytes)),
                    )
                    .with_context(|| format!("copy {}", self.source.join(relative).display()))?;
                    copied += meta.len();
                }
                Step::Leave => preserve_permissions(&dst, meta)?,
            }
            if meta.is_dir() {
                let saved = crate::ops::reader::directory(&dst)?;
                saved.set_times(fs::FileTimes::new().set_modified(meta.modified()?))?;
                saved.sync_all()?;
            }
            entries += 1;
            monitor.copying(relative, entries, total, copied, bytes)
        })?;
        ensure!(copied == bytes && entries == total, "incomplete copy");
        inventory.replay(&self.source, false, |_, _, relative, _| {
            monitor.verifying(relative)
        })?;

        // Prepare the old version without holding the workspace writer lock.
        let backup = if let Some(revision) = &self.replacement {
            let before = self.reviewed_file(revision)?;
            let bin = match recovery_bin {
                Some(bin) => bin.to_owned(),
                None => roots(state.context("missing file workspace")?)?.1,
            };
            monitor.preserving(0, before.len())?;
            let copy = Replacement::prepare(
                &bin,
                &self.target,
                &before,
                Some(&mut |n| monitor.preserving(n, before.len())),
            )?;
            {
                let file = crate::ops::reader::open(&payload)?;
                preserve_permissions(&payload, &before)?;
                file.sync_all()?;
            }
            Some((copy, before))
        } else {
            None
        };

        let _guard = self.check(state)?;
        stage.check()?;
        let staged = payload.symlink_metadata()?;
        monitor.before_commit()?;
        if let Some((copy, before)) = backup {
            let (id, time) = copy.publish()?;
            monitor.preserved(id, time, before.len());
            ensure!(
                ops::file_revision(&self.source.symlink_metadata()?)? == self.revision,
                RevisionConflict
            );
            stage.replace_file(&self.target, &payload, &target, &before)?;
        } else {
            rename_exclusive(&payload, &target)?;
        }
        crate::ops::reader::directory(&parent.path)
            .and_then(|directory| directory.sync_all())
            .context("destination sync failed")
            .context(Published)?;
        // The fd still points at the original parent even if an external
        // process moved it. Verify the user-visible path before removing data.
        let visible = dir.symlink_metadata().context(Published)?;
        let saved = self.target.symlink_metadata().context(Published)?;
        if identity(&visible) != self.parent || identity(&saved) != identity(&staged) {
            return Err(anyhow::Error::new(RevisionConflict).context(Published));
        }
        if moving {
            // A committed target must survive partial cleanup. Only unlink
            // the exact recorded entries, never recursively remove a live tree.
            let mut removed = 0;
            inventory
                .replay(&self.source, true, |step, path, relative, _| {
                    match step {
                        Step::Enter => return Ok(()),
                        Step::File => fs::remove_file(path),
                        Step::Leave => fs::remove_dir(path),
                    }
                    .with_context(|| format!("remove {}", self.source.join(relative).display()))?;
                    removed += 1;
                    monitor.cleaning(relative, removed, total);
                    Ok(())
                })
                .context("source cleanup incomplete")
                .context(Published)?;
        }
        Ok(())
    }
}

pub(super) fn copy_or_move(source: &Path, target: &Path, move_source: bool) -> Result<()> {
    Item::new(
        source.to_owned(),
        target.to_owned(),
        ops::file_revision(&source.symlink_metadata()?)?,
        None,
    )?
    .execute(move_source, None, None, &mut Monitor::default())
}

pub(super) fn restore_replacing(
    source: &Path,
    target: &Path,
    moving: bool,
    bin: &Path,
    revision: &str,
) -> Result<()> {
    Item::new(
        source.to_owned(),
        target.to_owned(),
        ops::file_revision(&source.symlink_metadata()?)?,
        Some(revision.to_owned()),
    )?
    .execute(moving, None, Some(bin), &mut Monitor::default())
}
