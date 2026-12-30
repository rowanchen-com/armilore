//! Keep each release on its own path. Only directories created by this request
//! can be abandoned, and nothing is ever copied into an existing tree.
use super::sandbox::Session;
use crate::{db::Database, files::Staging};
use anyhow::{Context, Result, ensure};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) struct Release {
    pub task: i64,
    tree: Staging,
    target: PathBuf,
}

impl Release {
    pub fn activate(&mut self) -> Result<()> {
        self.tree
            .publish_directory(&self.target)
            .context("release directory already exists or could not be created")
    }

    pub fn keep(&mut self) {
        self.tree.preserve();
    }
}

pub(super) fn stage(git: Session, target: PathBuf, task: i64, db: Database) -> Result<Release> {
    let parent = target.parent().context("missing release directory")?;
    if !parent.try_exists()? {
        fs::create_dir_all(parent)?;
        permissions(parent, 0o755)?;
    }
    ensure!(
        parent.symlink_metadata()?.is_dir(),
        "invalid projects directory"
    );
    {
        use std::os::unix::fs::MetadataExt;
        let meta = parent.metadata()?;
        ensure!(
            meta.uid() == 0 && meta.mode() & 0o022 == 0,
            "projects directory must be controlled by root"
        );
    }
    let tree = Staging::new(parent)?;
    super::recovery::record(&db, task, &git, Some(tree.checkpoint()?))?;
    let release = Release { task, tree, target };
    let root = git.export();
    ensure!(root.symlink_metadata()?.is_dir(), "missing Git checkout");
    let mut pending = vec![(root, release.tree.path().to_owned())];
    let mut files = 0u64;
    while let Some((source, destination)) = pending.pop() {
        for entry in fs::read_dir(source)? {
            if crate::tasks::flags(task).1 {
                return Err(crate::tasks::Cancelled.into());
            }
            let entry = entry?;
            let kind = entry.file_type()?;
            let to = destination.join(entry.file_name());
            if kind.is_dir() {
                fs::create_dir(&to)?;
                permissions(&to, 0o755)?;
                pending.push((entry.path(), to));
                continue;
            }
            ensure!(
                kind.is_file(),
                "Git symlinks require a prepared local directory"
            );
            fs::copy(entry.path(), &to)?;
            {
                use std::os::unix::fs::PermissionsExt;
                let executable = entry.metadata()?.permissions().mode() & 0o111 != 0;
                permissions(&to, if executable { 0o755 } else { 0o644 })?;
            }
            files += 1;
        }
    }
    ensure!(files > 0, "empty Git checkout");
    permissions(release.tree.path(), 0o755)?;
    Ok(release)
}

fn permissions(path: &Path, mode: u32) -> Result<()> {
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}
