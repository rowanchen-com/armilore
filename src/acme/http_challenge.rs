//! Serve public HTTP-01 key authorizations without exposing panel secrets.
use crate::config::Layout;
use anyhow::{Result, ensure};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

pub(super) struct ChallengeFile(PathBuf);

impl ChallengeFile {
    pub(super) fn publish(layout: &Layout, token: &str, content: &str) -> Result<Self> {
        let server = layout.docker_dir.join("sites-runtime").symlink_metadata()?;
        ensure!(server.is_dir(), "invalid server directory");
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                server.mode() & 0o022 == 0,
                "server directory is writable by other users"
            );
        }
        let mut dir = crate::config::acme_webroot(&layout.root);
        ensure_dir(&dir, &server)?;
        for part in [".well-known", "acme-challenge"] {
            dir.push(part);
            ensure_dir(&dir, &server)?;
        }
        let path = dir.join(token);
        let mut file = fs::File::create_new(&path)?;
        let challenge = Self(path);
        file.write_all(content.as_bytes())?;
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o644))?;
        }
        Ok(challenge)
    }
}

fn ensure_dir(path: &Path, _server: &fs::Metadata) -> Result<()> {
    let mut options = fs::DirBuilder::new();
    {
        use std::os::unix::fs::DirBuilderExt;
        options.mode(0o711);
    }
    match options.create(path) {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::AlreadyExists => {}
        Err(err) => return Err(err.into()),
    }
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_dir(),
        "invalid HTTP-01 directory: {}",
        path.display()
    );
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        ensure!(
            meta.uid() == _server.uid() && meta.mode() & 0o022 == 0,
            "unsafe owner or permissions on HTTP-01 directory: {}",
            path.display()
        );
        if meta.mode() & 0o111 != 0o111 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o711))?;
        }
    }
    Ok(())
}

impl Drop for ChallengeFile {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_file(&self.0)
            && err.kind() != ErrorKind::NotFound
        {
            tracing::warn!("ACME HTTP-01 cleanup failed: {err}");
        }
    }
}
