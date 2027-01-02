//! Ownership checks, atomic publication and rollback of both site files.
use super::PreparedSite;
use crate::sites::nginx::config_file_name_for;
use std::{fs, io::Write, path::Path};

/// Writes a new temporary file next to `path`, syncs it, then renames it over `path`.
pub(super) fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        ".armilore-site-{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o644).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = opts.open(&tmp)?;
    let result = (|| -> std::io::Result<()> {
        file.write_all(data)?;
        file.sync_all()
    })();
    drop(file);
    if let Err(err) = result {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Removes a file or symlink; a missing path is fine, a directory is an error.
pub(super) fn remove_existing_file(path: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.is_dir() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "path is a directory",
                ));
            }
            fs::remove_file(path)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

fn link_target(config: &Path) -> std::io::Result<std::path::PathBuf> {
    let invalid =
        || std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid site config path");
    let dir = config
        .parent()
        .and_then(Path::file_name)
        .ok_or_else(invalid)?;
    Ok(Path::new("..")
        .join(dir)
        .join(config.file_name().ok_or_else(invalid)?))
}

fn linked(enabled_path: &Path, config: &Path) -> std::io::Result<bool> {
    match fs::read_link(enabled_path) {
        Ok(target) if target == link_target(config)? => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unexpected sites-enabled entry: {}", enabled_path.display()),
        )),
    }
}

pub(super) fn set_site_enabled(prepared: &PreparedSite, enabled: bool) -> std::io::Result<()> {
    let path = &prepared.enabled_path;
    if linked(path, &prepared.config_path)? == enabled {
        return Ok(());
    }
    if !enabled {
        return fs::remove_file(path);
    }
    std::os::unix::fs::symlink(link_target(&prepared.config_path)?, path)
}

pub(super) fn rollback_site(
    prepared: &PreparedSite,
    old_config: Option<&[u8]>,
    old_enabled: bool,
) -> Result<(), String> {
    if let Some(bytes) = old_config {
        write_atomic(&prepared.config_path, bytes)
            .map_err(|err| format!("cannot restore config: {err}"))?;
    } else {
        remove_existing_file(&prepared.config_path)
            .map_err(|err| format!("cannot remove config: {err}"))?;
    }
    set_site_enabled(prepared, old_enabled)
        .map_err(|err| format!("cannot restore enabled link: {err}"))
}

/// Never replace an unrelated file inside a system-managed configuration directory.
pub(super) fn read_owned_config(
    paths: &super::NginxPaths,
    id: i64,
    site_type: &str,
) -> Result<(Option<Vec<u8>>, bool), String> {
    for dir in [&paths.enabled, &paths.available, &paths.logs] {
        if dir.is_symlink() {
            return Err(format!("expected a real directory: {}", dir.display()));
        }
    }
    let file = config_file_name_for(id, site_type);
    let path = &paths.available.join(&file);
    let enabled_path = paths.enabled.join(&file);
    let config = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= 4 * 1024 * 1024 => {
            let bytes = crate::catalog::instances::snapshots::read_file(path, 4 * 1024 * 1024)
                .map_err(|e| e.to_string())?;
            if !bytes.starts_with(format!("# Managed by Armilore. site_id={id};").as_bytes()) {
                return Err(format!(
                    "refusing to modify an unmanaged config: {}",
                    path.display()
                ));
            }
            Some(bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
        Ok(_) => return Err(format!("invalid configuration file: {}", path.display())),
    };
    let enabled = linked(&enabled_path, path).map_err(|e| e.to_string())?;
    Ok((config, enabled))
}
