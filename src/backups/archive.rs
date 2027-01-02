use super::drain_errors;
use crate::ops::{metadata_unchanged, rename_exclusive};
use anyhow::{Context, Result, bail, ensure};
use std::fs;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use uuid::Uuid;

fn ensure_unmounted(root: &Path) -> Result<()> {
    crate::ops::mounts::verify(&root.canonicalize()?, false, &[])
}

pub(super) fn archive_directory(
    src_dir: &Path,
    dst_tar_gz: &Path,
    task: Option<i64>,
) -> Result<()> {
    ensure_unmounted(src_dir)?;
    let parent = src_dir.parent().context("source dir has no parent")?;
    let name = src_dir.file_name().context("invalid source dir name")?;
    write_tar(parent, name, dst_tar_gz, task, "")
}

// Keep the archive independent of its original path. Restoring a directory
// must also work when its original parent has been lost.
pub(super) fn archive_contents(
    root: &Path,
    dst: &Path,
    task: Option<i64>,
    rules: &str,
) -> Result<()> {
    write_tar(root, std::ffi::OsStr::new("."), dst, task, rules)
}

fn write_tar(
    parent: &Path,
    name: &std::ffi::OsStr,
    dst_tar_gz: &Path,
    task: Option<i64>,
    rules: &str,
) -> Result<()> {
    let control = task.map(crate::tasks::Control::register).transpose()?;
    let mut cmd = Command::new("tar");
    cmd.arg("--one-file-system");
    cmd.process_group(0);
    if !rules.is_empty() {
        // Keep the archive root itself even for patterns like ".*".
        // Relative paths are rooted, single-component globs apply at any depth.
        cmd.arg("--anchored");
        for rule in rules.lines() {
            cmd.arg(format!("--exclude=./{rule}"));
            if !rule.contains('/') {
                cmd.arg(format!("--exclude=./*/{rule}"));
            }
        }
    }
    let mut child = cmd
        .arg("-czf")
        .arg(std::path::absolute(dst_tar_gz)?)
        .current_dir(parent)
        .arg("--")
        .arg(name)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("failed to execute tar")?;
    let errors = drain_errors(child.stderr.take().context("missing archive stderr")?);
    let result = crate::tasks::wait_export(&mut child, control);
    let detail = errors.join().unwrap_or_default();
    if !result.as_ref().is_ok_and(|exit| exit.success()) {
        let _ = fs::remove_file(dst_tar_gz);
        result?;
        bail!("backup tar failed: {detail}");
    }
    Ok(())
}

pub(super) struct Parts(pub PathBuf);

impl Drop for Parts {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.0) {
            tracing::warn!(
                "cannot clean up backup staging {}: {error}",
                self.0.display()
            );
        }
    }
}

impl Parts {
    pub fn create(dst: &Path) -> Result<Self> {
        let stage = dst.with_file_name(format!(".pending-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&stage)?;
        Ok(Self(stage))
    }
}

pub(super) fn member(dir: &Path, name: &str) -> Result<PathBuf> {
    let path = dir.join(name);
    ensure!(
        path.symlink_metadata()?.is_file(),
        "missing backup component {name}"
    );
    Ok(path)
}

pub(super) struct PreparedDirectory {
    stage: std::path::PathBuf,
    restored: std::path::PathBuf,
    preserve: bool,
}

impl Drop for PreparedDirectory {
    fn drop(&mut self) {
        if self.preserve {
            return;
        }
        if let Err(err) = ensure_unmounted(&self.stage) {
            tracing::warn!(
                "retaining restore directory {}: {err}",
                self.stage.display()
            );
            return;
        }
        if let Err(err) = fs::remove_dir_all(&self.stage) {
            tracing::warn!("restore cleanup {}: {err}", self.stage.display());
        }
    }
}

pub(super) fn unpack_directory(archive: &Path, target: &Path) -> Result<PreparedDirectory> {
    prepare(archive, target, false)
}
pub(super) fn unpack_contents(archive: &Path, target: &Path) -> Result<PreparedDirectory> {
    prepare(archive, target, true)
}

fn prepare(archive: &Path, target: &Path, contents: bool) -> Result<PreparedDirectory> {
    let parent = target.parent().context("invalid restore root")?;
    let name = if contents {
        std::ffi::OsStr::new("contents")
    } else {
        target.file_name().context("missing archive root")?
    };
    let stage = parent.join(format!(".armilore-restore-{}", uuid::Uuid::new_v4()));
    let mut builder = fs::DirBuilder::new();
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&stage)?;
    let prepared = PreparedDirectory {
        restored: stage.join(name),
        stage,
        preserve: false,
    };
    let stage = &prepared.stage;
    let mut cmd = Command::new("tar");
    cmd.arg("-xzf").arg(std::path::absolute(archive)?);
    if contents {
        builder.create(&prepared.restored)?;
        cmd.current_dir(&prepared.restored);
    } else {
        cmd.current_dir(stage).arg("--").arg(name);
    }
    let out = cmd.output().context("cannot unpack backup")?;
    ensure!(
        out.status.success(),
        "could not extract expected root: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    ensure!(
        prepared.restored != stage.join(".previous")
            && prepared.restored.symlink_metadata()?.is_dir()
            && fs::read_dir(stage)?.count() == 1,
        "archive must contain exactly one directory"
    );
    Ok(prepared)
}

impl PreparedDirectory {
    pub(super) fn staged_path(&self) -> &Path {
        &self.restored
    }

    pub(super) fn install(
        self,
        target: &Path,
        before: Option<&fs::Metadata>,
        commit: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        self.install_with_recovery(target, before, commit, || Ok(()))
    }

    pub(super) fn install_with_recovery(
        mut self,
        target: &Path,
        before: Option<&fs::Metadata>,
        commit: impl FnOnce() -> Result<()>,
        recover: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let incoming = self.restored.symlink_metadata()?;
        ensure!(incoming.is_dir(), "expected a prepared directory");
        if let Some(meta) = before {
            ensure_unmounted(target)?;
            ensure!(
                metadata_unchanged(meta, &target.symlink_metadata()?)?,
                "restore destination changed after safety backup"
            );
            self.replace(target)?;
        } else {
            rename_exclusive(&self.restored, target)?;
        }

        // Until the settings commit succeeds, an interrupted restore must retain the old tree.
        self.preserve = true;
        if let Some(meta) = before {
            ensure!(
                same_directory(meta, &self.restored.symlink_metadata()?)?,
                "restore target was replaced concurrently; prior contents kept at {}",
                self.restored.display()
            );
        }
        if let Err(error) = self.sync_parents(target).and_then(|()| commit()) {
            if let Err(rollback) = self.undo(target, &incoming, before.is_some()) {
                bail!(
                    "restore failed: {error:#}; directory rollback failed: {rollback:#}; inspect {} and {}",
                    target.display(),
                    self.stage.display()
                );
            }
            if let Err(undo) = recover() {
                bail!(
                    "restore failed: {error:#}; original directory restored but container recovery failed: {undo:#}; inspect {}",
                    self.stage.display()
                );
            }
            self.preserve = false;
            return Err(error.context("directory change rolled back"));
        }
        self.preserve = false;
        Ok(())
    }

    fn replace(&mut self, target: &Path) -> Result<()> {
        crate::ops::exchange_paths(&self.restored, target)
            .context("atomic directory exchange failed; original location unchanged")
    }

    fn sync_parents(&self, _target: &Path) -> Result<()> {
        {
            let parent = _target.parent().context("missing restore parent")?;
            for dir in [parent, self.stage.as_path()] {
                crate::ops::reader::directory(dir)?.sync_all()?;
            }
        }
        Ok(())
    }

    fn undo(&self, target: &Path, incoming: &fs::Metadata, had_original: bool) -> Result<()> {
        ensure_unmounted(target)?;
        ensure!(
            same_directory(incoming, &target.symlink_metadata()?)?,
            "installed directory changed during restore"
        );
        if had_original {
            crate::ops::exchange_paths(target, &self.restored)?;
        } else {
            rename_exclusive(target, &self.restored)?;
        }
        self.sync_parents(target)
    }
}

fn same_directory(before: &fs::Metadata, after: &fs::Metadata) -> Result<bool> {
    {
        use std::os::unix::fs::MetadataExt;
        Ok(after.is_dir() && before.dev() == after.dev() && before.ino() == after.ino())
    }
}
