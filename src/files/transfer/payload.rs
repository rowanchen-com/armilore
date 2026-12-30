//! Stage on the destination mount, including bind mounts and separate data disks.
//! On Linux retain both directory descriptors for each operation. Never follow a
//! replacement symlink or recursively delete a path in a user-writable directory.
use crate::files::{identity, staging::Folder};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub(super) struct Payload {
    parent: Folder,
    stage: Folder,
    name: String,
}

impl Payload {
    pub(super) fn stage_name(id: &str) -> String {
        format!(".armilore-upload-{id}")
    }

    fn open(parent: Folder, id: &str, create: bool) -> Result<Self> {
        let name = Self::stage_name(id);
        let dir = parent.path.join(&name);
        if create {
            let mut builder = fs::DirBuilder::new();
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(&dir)?;
        }
        let stage = Folder::open(&dir)?;
        {
            use std::os::unix::fs::MetadataExt;
            // SAFETY: geteuid has no preconditions.
            ensure!(
                stage.meta.uid() == unsafe { libc::geteuid() } && stage.meta.mode() & 0o077 == 0,
                "invalid upload storage permissions"
            );
        }
        Ok(Self {
            parent,
            stage,
            name,
        })
    }

    pub(super) fn create(dir: &Path, id: &str) -> Result<(Self, fs::File)> {
        let payload = Self::open(Folder::open(dir)?, id, true)?;
        match crate::files::create_private(&payload.data()) {
            Ok(file) => Ok((payload, file)),
            Err(err) => {
                let _ = fs::remove_dir(payload.parent.path.join(&payload.name));
                Err(err.into())
            }
        }
    }

    pub(super) fn identities(&self) -> (String, String) {
        (identity(&self.parent.meta), identity(&self.stage.meta))
    }

    pub(super) fn reopen(dir: &Path, id: &str, parent_id: &str, stage_id: &str) -> Result<Self> {
        let parent = Folder::open(dir)?;
        ensure!(
            identity(&parent.meta) == parent_id,
            "upload directory changed"
        );
        let payload = Self::open(parent, id, false)?;
        ensure!(
            identity(&payload.stage.meta) == stage_id,
            "upload storage changed"
        );
        Ok(payload)
    }

    pub(super) fn data(&self) -> PathBuf {
        self.stage.path.join("data")
    }

    pub(super) fn destination(&self, target: &Path) -> Result<PathBuf> {
        let meta = target
            .parent()
            .context("invalid upload path")?
            .symlink_metadata()?;
        ensure!(
            meta.is_dir() && identity(&self.parent.meta) == identity(&meta),
            "upload directory changed"
        );
        Ok(self
            .parent
            .path
            .join(target.file_name().context("missing upload name")?))
    }

    pub(super) fn remove(&self) -> Result<()> {
        if let Err(e) = fs::remove_file(self.data())
            && e.kind() != ErrorKind::NotFound
        {
            return Err(e.into());
        }
        let dir = self.parent.path.join(&self.name);
        let meta = dir.symlink_metadata()?;
        ensure!(
            meta.is_dir() && identity(&meta) == identity(&self.stage.meta),
            "upload storage changed"
        );
        fs::remove_dir(dir)?;
        Ok(())
    }
}
