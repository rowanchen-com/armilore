//! Managed Docker paths and backups. Resolve host files on the node running Docker.
use crate::config::Layout;
use anyhow::{Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) async fn docker_root() -> Result<PathBuf> {
    Ok(Path::new(
        super::run(&["info", "--format", "{{.DockerRootDir}}"], 12, 4096)
            .await?
            .trim(),
    )
    .canonicalize()?)
}

pub(super) fn source(layout: &Layout, raw: &str, remote: bool, archive: bool) -> Result<PathBuf> {
    let path = Path::new(raw);
    ensure!(
        !path.is_symlink(),
        "select a real path instead of a symbolic link"
    );
    let path = path.canonicalize()?;
    ensure!(path.parent().is_some(), "select a project directory");
    if remote {
        let allowed = [&layout.docker_dir, &layout.sites_dir]
            .into_iter()
            .chain(archive.then_some(&layout.backup_dir))
            .any(|root| {
                !root.is_symlink() && root.canonicalize().is_ok_and(|base| path.starts_with(base))
            });
        ensure!(
            allowed,
            "select a managed Docker or site directory, or an archive under backups"
        );
    }
    Ok(path)
}

fn directory(path: &Path, create: bool) -> Result<()> {
    if !path.try_exists()? {
        if !create {
            ensure!(!path.is_symlink(), "invalid backup symlink");
            return Ok(());
        }
        let mut builder = fs::DirBuilder::new();
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(path)?;
    }
    ensure!(
        path.symlink_metadata()?.is_dir(),
        "invalid backup directory"
    );
    Ok(())
}

pub(super) fn backups(layout: &Layout, parts: &[&str], create: bool) -> Result<PathBuf> {
    let mut path = layout.backup_dir.clone();
    directory(&path, create)?;
    for part in std::iter::once("docker").chain(parts.iter().copied()) {
        ensure!(super::valid_name(part), "invalid backup folder name");
        path.push(part);
        directory(&path, create)?;
    }
    Ok(path)
}

pub(crate) fn reserve(dir: &Path, size: u64) -> Result<()> {
    ensure!(
        crate::ops::archive_space(dir, size)?.sufficient,
        "insufficient space for Docker archive"
    );
    Ok(())
}

// Pass the descriptor directly to Docker. Track bytes via the shared file
// offset; never buffer the payload in a task, log or Agent RPC.
pub(super) async fn stream(
    file: &fs::File,
    args: &[&str],
    export: bool,
    publish: &(dyn Fn(String) + Sync),
) -> Result<super::cli::CliOutput> {
    use super::cli::{Streams, execute};
    let io = Streams::Archive {
        file,
        export,
        total: if export { 0 } else { file.metadata()?.len() },
        publish,
    };
    execute(
        tokio::process::Command::new("docker"),
        args,
        900,
        64 * 1024,
        io,
        None,
    )
    .await
}
