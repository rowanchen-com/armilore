//! Atomic publication and rollback of managed files.
use anyhow::{Result, bail, ensure};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

pub(crate) fn rename_exclusive(source: &Path, destination: &Path) -> io::Result<()> {
    rename_with_flags(source, destination, libc::RENAME_NOREPLACE)
}

pub(crate) fn exchange_paths(source: &Path, destination: &Path) -> io::Result<()> {
    rename_with_flags(source, destination, libc::RENAME_EXCHANGE)
}

fn rename_with_flags(source: &Path, destination: &Path, flags: libc::c_uint) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(destination.as_os_str().as_bytes())?;
    // SAFETY: both NUL-terminated paths remain alive for the entire system call.
    let result = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            flags,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// Opaque version of a local file, using the same identity and timestamps as write preconditions.
pub(crate) fn file_revision(meta: &fs::Metadata) -> Result<String> {
    let identity = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
    };
    Ok(crate::auth::sha256_hex(format!(
        "{identity:?}:{}:{:?}",
        meta.len(),
        meta.modified()?
    )))
}

pub(crate) fn metadata_unchanged(before: &fs::Metadata, after: &fs::Metadata) -> Result<bool> {
    {
        use std::os::unix::fs::MetadataExt;
        if (
            before.dev(),
            before.ino(),
            before.ctime(),
            before.ctime_nsec(),
        ) != (after.dev(), after.ino(), after.ctime(), after.ctime_nsec())
        {
            return Ok(false);
        }
    }
    Ok(before.file_type() == after.file_type()
        && before.len() == after.len()
        && before.modified()? == after.modified()?)
}

/// Atomically replaces an existing regular file (or creates a new regular file) via
/// same-directory temporary file + fsync + rename, preserving file permissions on Unix.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let existing_meta = match path.symlink_metadata() {
        Ok(m) => {
            ensure!(m.is_file(), "target is not a regular file");
            Some(m)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(err.into()),
    };

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }

    let tmp = path.with_file_name(format!(".armilore-{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let mut dest = options.open(&tmp)?;
    let written = (|| -> Result<()> {
        dest.write_all(bytes)?;
        if let Some(ref meta) = existing_meta {
            {
                use std::os::unix::fs::MetadataExt;
                std::os::unix::fs::chown(&tmp, Some(meta.uid()), Some(meta.gid()))?;
            }
            dest.set_permissions(meta.permissions())?;
        }
        dest.sync_all()?;
        drop(dest);
        if let Some(before) = existing_meta {
            ensure!(
                metadata_unchanged(&before, &path.symlink_metadata()?)?,
                "file changed during write"
            );
            fs::rename(&tmp, path)?;
        } else {
            rename_exclusive(&tmp, path)?;
        }
        Ok(())
    })();

    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Snapshot of one or more configuration files before mutation so any validation or
/// reload failure restores the previous bytes atomically.
pub struct FileBackup {
    entries: Vec<(PathBuf, Option<Vec<u8>>)>,
    applied: usize,
}

impl FileBackup {
    /// Captures the current contents of existing regular files. Rejects symlinks/directories.
    pub fn capture_existing(paths: &[&Path]) -> Result<Self> {
        Self::capture(paths, false)
    }

    /// Captures files that may or may not yet exist on disk.
    pub fn capture_optional(paths: &[&Path]) -> Result<Self> {
        Self::capture(paths, true)
    }

    fn capture(paths: &[&Path], allow_missing: bool) -> Result<Self> {
        use std::io::Read;
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

        let mut entries = Vec::with_capacity(paths.len());
        for &path in paths {
            // Validate and read the same descriptor. An exchanged symlink or
            // FIFO must neither redirect the backup nor block the task.
            match fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(path)
            {
                Ok(file) => {
                    let meta = file.metadata()?;
                    ensure!(
                        meta.is_file() && meta.nlink() == 1,
                        "cannot edit links or non-files"
                    );
                    let mut bytes = Vec::new();
                    file.take(meta.len().saturating_add(1))
                        .read_to_end(&mut bytes)?;
                    ensure!(
                        bytes.len() as u64 == meta.len()
                            && metadata_unchanged(&meta, &path.symlink_metadata()?)?,
                        "file changed during backup"
                    );
                    entries.push((path.to_path_buf(), Some(bytes)));
                }
                Err(err) if allow_missing && err.kind() == io::ErrorKind::NotFound => {
                    entries.push((path.to_path_buf(), None));
                }
                Err(err) => return Err(err.into()),
            }
        }
        Ok(Self {
            entries,
            applied: 0,
        })
    }

    /// Compare against the bytes actually captured for rollback, before replacing them.
    pub(crate) fn matches_original(&self, path: &Path, bytes: &[u8]) -> bool {
        self.entries
            .iter()
            .any(|(saved, original)| saved == path && original.as_deref() == Some(bytes))
    }

    /// Atomically applies new contents in lockstep with the captured paths.
    pub fn apply_writes(&mut self, writes: &[(&Path, &[u8])]) -> Result<()> {
        ensure!(
            self.applied == 0
                && self.entries.len() == writes.len()
                && self
                    .entries
                    .iter()
                    .zip(writes)
                    .all(|((saved, _), (path, _))| saved.as_path() == *path),
            "writes must match the captured paths in order"
        );
        for &(path, bytes) in writes {
            write_atomic(path, bytes)?;
            self.applied += 1;
        }
        Ok(())
    }

    /// Restores every already-mutated file in reverse order.
    pub fn rollback(&self) -> Result<()> {
        let mut errors = Vec::new();
        for (path, original) in self.entries[..self.applied].iter().rev() {
            match original {
                Some(bytes) => {
                    if let Err(err) = write_atomic(path, bytes) {
                        errors.push(format!("{}: {err}", path.display()));
                    }
                }
                None => {
                    if let Err(err) = fs::remove_file(path)
                        && err.kind() != std::io::ErrorKind::NotFound
                    {
                        errors.push(format!("{}: {err}", path.display()));
                    }
                }
            }
        }
        if !errors.is_empty() {
            bail!("rollback failed: {}", errors.join(", "));
        }
        Ok(())
    }
}
