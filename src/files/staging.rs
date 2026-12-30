//! Stage file changes and publish complete outputs.
use super::RevisionConflict;
use super::identity;
use crate::ops::metadata_unchanged;
use anyhow::{Context, Result, ensure};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

#[derive(Debug)]
pub(super) struct Published;
impl std::fmt::Display for Published {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("destination published, check source and destination before retrying")
    }
}

pub(super) fn directory(path: &Path) -> Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    Ok(fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(path)?)
}
pub(super) fn anchored(dir: &fs::File) -> PathBuf {
    use std::os::fd::AsRawFd;
    PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
}

pub(super) struct Folder {
    pub(super) path: PathBuf,
    pub(super) meta: fs::Metadata,
    _fd: fs::File,
}

impl Folder {
    pub(super) fn open(dir: &Path) -> Result<Self> {
        {
            let fd = crate::files::staging::directory(dir)?;
            Ok(Self {
                path: crate::files::staging::anchored(&fd),
                meta: fd.metadata()?,
                _fd: fd,
            })
        }
    }
}

pub(crate) struct Staging {
    path: PathBuf,
    identity: String,
    preserve: bool,
    published: bool,
}

impl Staging {
    pub(crate) fn new(parent: &Path) -> Result<Self> {
        let path = parent.join(format!(".armilore-stage-{}", uuid::Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path)?;
        let identity = super::identity(&path.symlink_metadata()?);
        Ok(Self {
            path,
            identity,
            preserve: false,
            published: false,
        })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn check(&self) -> Result<()> {
        let meta = self.path.symlink_metadata()?;
        ensure!(
            meta.is_dir() && super::identity(&meta) == self.identity,
            super::RevisionConflict
        );
        Ok(())
    }

    pub(crate) fn preserve(&mut self) {
        self.preserve = true;
    }

    pub(crate) fn checkpoint(&self) -> Result<(&str, &str)> {
        self.check()?;
        let name = self
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .context("invalid staging directory")?;
        Ok((name, &self.identity))
    }

    /// Only the hidden, unpublished directory is eligible after a restart.
    pub(crate) fn discard_interrupted(parent: &Path, name: &str, identity: &str) -> Result<()> {
        let id = name
            .strip_prefix(".armilore-stage-")
            .context("invalid staging name")?;
        ensure!(
            uuid::Uuid::parse_str(id)?.to_string() == id,
            "invalid staging ID"
        );
        let path = parent.join(name);
        if !path.try_exists()? {
            return Ok(());
        }
        let meta = path.symlink_metadata()?;
        ensure!(
            parent.symlink_metadata()?.is_dir()
                && meta.is_dir()
                && super::identity(&meta) == identity,
            RevisionConflict
        );
        crate::ops::mounts::verify(&path.canonicalize()?, false, &[])?;
        fs::remove_dir_all(path)?;
        Ok(())
    }

    /// Keep the guard armed while the consumer checks the new directory.
    pub(crate) fn publish_directory(&mut self, target: &Path) -> Result<()> {
        self.check()?;
        crate::ops::rename_exclusive(&self.path, target)?;
        self.path = target.to_path_buf();
        self.published = true;
        Ok(())
    }

    // Keep the previous file until we know it is the reviewed version.
    pub(super) fn replace_file(
        &mut self,
        _display: &Path,
        payload: &Path,
        target: &Path,
        before: &fs::Metadata,
    ) -> Result<()> {
        self.check()?;
        ensure!(
            metadata_unchanged(before, &target.symlink_metadata()?)?,
            RevisionConflict
        );
        {
            use std::os::unix::fs::MetadataExt;
            // Exchange keeps a concurrent writer's file in the staging area.
            // Renaming changes ctime, so check inode, size and mtime here.
            let staged = identity(&payload.symlink_metadata()?);
            crate::ops::exchange_paths(payload, target)?;
            if payload.symlink_metadata().is_ok_and(|old| {
                replaceable(&old)
                    && identity(&old) == identity(before)
                    && old.len() == before.len()
                    && old.mode() == before.mode()
                    && old.uid() == before.uid()
                    && old.gid() == before.gid()
                    && old.modified().ok() == before.modified().ok()
            }) {
                return Ok(());
            }
            if target
                .symlink_metadata()
                .is_ok_and(|visible| identity(&visible) == staged)
                && crate::ops::exchange_paths(payload, target).is_ok()
            {
                return Err(RevisionConflict.into());
            }
            self.preserve();
            let location = _display.with_file_name(self.path().file_name().unwrap_or_default());
            Err(anyhow::anyhow!(
                "concurrent replacement, inspect {}",
                location.display()
            ))
            .context(Published)
        }
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.preserve || self.check().is_err() {
            return;
        }
        if self.published
            && let Err(err) = self
                .path
                .canonicalize()
                .map_err(anyhow::Error::from)
                .and_then(|path| crate::ops::mounts::verify(&path, false, &[]))
        {
            tracing::warn!("retain published directory {}: {err}", self.path.display());
            return;
        }
        if let Err(e) = fs::remove_dir_all(&self.path) {
            tracing::warn!("cannot clean up {}: {e}", self.path.display());
        }
    }
}

// Shared by name inspection, upload and file transfer. Replacing a hard
// link or a file with special mode bits would change its semantics.
pub(super) fn replaceable(meta: &fs::Metadata) -> bool {
    {
        use std::os::unix::fs::MetadataExt;
        meta.is_file() && meta.nlink() == 1 && meta.mode() & 0o7000 == 0
    }
}

pub(super) fn ensure_absent(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("destination already exists: {}", path.display()),
        )
        .into()),
    }
}

pub(super) fn copy_regular_with_progress(
    src: &Path,
    dst: &Path,
    expected: &fs::Metadata,
    mut checkpoint: Option<&mut dyn FnMut(u64) -> Result<()>>,
) -> Result<()> {
    let mut reader = super::open_regular(src)?;
    ensure!(
        expected.is_file() && metadata_unchanged(expected, &reader.metadata()?)?,
        RevisionConflict
    );
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut writer = opts.open(dst)?;
    use io::Read;
    let limit = expected.len().saturating_add(1);
    let mut copied = 0;
    while copied < limit {
        let chunk = if checkpoint.is_some() {
            (limit - copied).min(8 * 1024 * 1024)
        } else {
            limit - copied
        };
        let written = io::copy(&mut (&mut reader).take(chunk), &mut writer)?;
        copied += written;
        if written < chunk {
            break;
        }
        if let Some(report) = checkpoint.as_mut() {
            report(copied)?;
        }
    }
    ensure!(
        copied == expected.len() && metadata_unchanged(expected, &reader.metadata()?)?,
        RevisionConflict
    );
    preserve_permissions(dst, expected)?;
    writer.set_times(fs::FileTimes::new().set_modified(expected.modified()?))?;
    writer.sync_all().context("cannot sync copied file")?;
    Ok(())
}

pub(super) fn preserve_permissions(dst: &Path, meta: &fs::Metadata) -> Result<()> {
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        std::os::unix::fs::chown(dst, Some(meta.uid()), Some(meta.gid()))?;
        fs::set_permissions(dst, fs::Permissions::from_mode(meta.mode() & 0o777))?;
    }
    Ok(())
}
