//! The worker reads htpasswd at request time, outside the master's root privileges.
//! Keep hashes out of both the document root and the panel's private config tree.
use anyhow::{Result, ensure};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(super) struct Backup {
    path: PathBuf,
    original: Option<(Vec<u8>, fs::Metadata)>,
}

impl Backup {
    pub(super) fn rollback(self) -> Result<()> {
        if let Some((bytes, metadata)) = self.original {
            let group = (metadata.mode() & 0o040 != 0).then_some(metadata.gid());
            replace(&self.path, &bytes, group, true)?;
        } else {
            fs::remove_file(self.path)?;
        }
        Ok(())
    }
}

pub(super) fn check_worker(dir: &Path, site: i64, group: u32) -> Result<()> {
    let metadata = dir
        .join(format!("site-{site}.htpasswd"))
        .symlink_metadata()?;
    ensure!(
        metadata.is_file(),
        "invalid authentication file on site {site}"
    );
    ensure!(
        metadata.gid() == group && metadata.mode() & 0o040 != 0,
        "Nginx worker group cannot read the password file for site {site}"
    );
    Ok(())
}

pub(super) fn publish(dir: &Path, site: i64, entry: &str, group: Option<u32>) -> Result<Backup> {
    let server = dir
        .parent()
        .ok_or_else(|| anyhow::anyhow!("missing server directory"))?;
    for path in [server, dir] {
        if path == dir
            && let Err(e) = create_private_dir(path)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e.into());
        }
        let meta = fs::symlink_metadata(path)?;
        ensure!(
            meta.is_dir(),
            "invalid authentication path: {}",
            path.display()
        );
        if let Some(gid) = group {
            ensure!(
                meta.uid() == 0 && meta.mode() & 0o022 == 0,
                "unsafe owner or permissions on {}",
                path.display()
            );
            if path == server {
                let traverse = if meta.gid() == gid { 0o010 } else { 0o001 };
                ensure!(
                    meta.mode() & traverse != 0,
                    "Nginx worker cannot traverse {}",
                    path.display()
                );
            }
        }
    }
    // Shared by managed web containers. Only the owning worker group of
    // each site may read its file. Workers cannot list or write the directory.
    fs::set_permissions(
        dir,
        fs::Permissions::from_mode(if group.is_some() { 0o711 } else { 0o700 }),
    )?;
    let path = dir.join(format!("site-{site}.htpasswd"));
    let original = match path.symlink_metadata() {
        Ok(meta) => {
            ensure!(
                meta.is_file() && meta.len() <= 65536,
                "invalid site password file"
            );
            ensure!(
                meta.nlink() == 1 && (group.is_none() || meta.uid() == 0),
                "unsafe site password file"
            );
            let bytes = crate::catalog::instances::snapshots::read_file(&path, 65536)?;
            ensure!(
                crate::ops::metadata_unchanged(&meta, &path.symlink_metadata()?)?,
                "site password file changed while reading"
            );
            Some((bytes, meta))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    replace(&path, entry.as_bytes(), group, original.is_some())?;
    Ok(Backup { path, original })
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)
}

// Set the final group before publishing, so changing workers never gives
// the old group even a transient view of the new password hash.
fn replace(path: &Path, bytes: &[u8], group: Option<u32>, existing: bool) -> Result<()> {
    let pending = path.with_file_name(format!(".{}.htpasswd", uuid::Uuid::new_v4().simple()));
    crate::ops::write_atomic(&pending, bytes)?;
    let result = (|| -> Result<()> {
        if let Some(gid) = group {
            std::os::unix::fs::chown(&pending, None, Some(gid))?;
            fs::set_permissions(&pending, fs::Permissions::from_mode(0o640))?;
        }
        if existing {
            fs::rename(&pending, path)?;
        } else {
            crate::ops::rename_exclusive(&pending, path)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(pending);
    }
    result
}
