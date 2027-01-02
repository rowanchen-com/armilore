//! Checkpoints live outside the browsable workspace. Only canonical upload IDs
//! are eligible for expiry, and the sweeper takes the same lock as the writer.
use super::super::payload::Payload;
use super::{Session, Upload, lock_key};
use crate::{files::roots, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Duration,
};

pub(super) const RETENTION: Duration = Duration::from_secs(24 * 3600);

impl Session {
    pub(super) fn payload(&self, checkpoint: &Path) -> Result<Payload> {
        let id = checkpoint
            .file_name()
            .and_then(|v| v.to_str())
            .context("invalid upload id")?;
        Payload::reopen(Path::new(&self.dir), id, &self.parent, &self.stage)
    }

    pub(super) fn cleanup(&self, checkpoint: &Path) -> Result<()> {
        match self.payload(checkpoint) {
            Ok(payload) => payload.remove(),
            Err(e)
                if e.downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == ErrorKind::NotFound) =>
            {
                Ok(())
            }
            Err(e) => Err(e),
        }
    }
}

pub(super) fn root(state: &AppState) -> Result<PathBuf> {
    ensure!(
        !state.layout.recovery_dir.is_symlink()
            && !state
                .layout
                .recovery_dir
                .parent()
                .is_some_and(Path::is_symlink),
        "invalid recovery storage"
    );
    let dir = roots(state)?.1.join("uploads");
    let mut builder = fs::DirBuilder::new();
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    if let Err(err) = builder.create(&dir)
        && err.kind() != ErrorKind::AlreadyExists
    {
        return Err(err.into());
    }
    ensure!(dir.symlink_metadata()?.is_dir(), "invalid upload storage");
    Ok(dir)
}

pub(super) fn valid(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
}

fn idle(dir: &Path) -> Result<bool> {
    let time = match dir.join("hashes").symlink_metadata() {
        Ok(meta) => meta.modified()?,
        Err(e) if e.kind() == ErrorKind::NotFound => dir.symlink_metadata()?.modified()?,
        Err(e) => return Err(e.into()),
    };
    Ok(time.elapsed().is_ok_and(|t| t >= RETENTION))
}

pub(super) fn create(state: &AppState, id: &str, mut info: Session) -> Result<Upload> {
    let dir = root(state)?.join(id);
    let mut builder = fs::DirBuilder::new();
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir)?;
    if info.binding.is_some() {
        info.dir = crate::files::clean_path_str(&dir);
    }
    let result = (|| -> Result<()> {
        crate::files::create_private(&dir.join("hashes"))?;
        let (payload, _) = Payload::create(Path::new(&info.dir), id)?;
        (info.parent, info.stage) = payload.identities();
        // Directory scans can run while an upload is being initialized.
        // Publish only a complete manifest, never a partially written JSON file.
        let stored = serde_json::to_vec(&info)
            .map_err(anyhow::Error::from)
            .and_then(|bytes| ops::write_atomic(&dir.join("session.json"), &bytes));
        if stored.is_err() {
            let _ = payload.remove();
        }
        stored
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&dir);
    }
    result?;
    Ok(Upload { dir, session: info })
}

pub(super) fn load(state: &AppState, id: &str, owner: &str) -> Result<Option<(PathBuf, Session)>> {
    if !valid(id) {
        return Ok(None);
    }
    let dir = root(state)?.join(id);
    // Remote checkpoints carry their own authenticated expiry. Their hash
    // ledger is empty and does not reflect the last download activity.
    if !dir.try_exists()? || !dir.symlink_metadata()?.is_dir() || (owner != "remote" && idle(&dir)?)
    {
        return Ok(None);
    }
    let info: Session =
        serde_json::from_slice(&crate::ops::reader::bytes(dir.join("session.json"))?)?;
    Ok((info.owner == owner).then_some((dir, info)))
}

fn expire(dir: &Path, downloads_claimed: bool) -> Result<()> {
    let expired = idle(dir)?;
    let manifest = dir.join("session.json");
    if manifest.try_exists()? {
        let info: Session = serde_json::from_slice(&crate::ops::reader::bytes(manifest)?)?;
        // A live remote transfer holds lock_key(id) for its entire duration.
        // If startup could not enumerate jobs, leave remote payloads alone.
        let remove = if info.owner == "remote" {
            downloads_claimed
        } else {
            expired
        };
        if !remove {
            return Ok(());
        }
        info.cleanup(dir)?;
    } else if !expired {
        return Ok(());
    }
    fs::remove_dir_all(dir).context("cannot remove expired upload")
}

/// Called under WRITER, which also guards creation and publication. A folder
/// containing unfinished bytes cannot be renamed into an orphan or archived.
pub(super) fn ensure_idle_subtree(state: &AppState, path: &Path) -> Result<()> {
    if !state.layout.recovery_dir.join("uploads").try_exists()? {
        return Ok(());
    }
    for item in fs::read_dir(root(state)?)? {
        let item = item?;
        if !valid(&item.file_name().to_string_lossy()) || !item.file_type()?.is_dir() {
            continue;
        }
        let dir = item.path();
        if dir.join("receipt.json").try_exists()? {
            continue;
        }
        let raw = match crate::ops::reader::bytes(dir.join("session.json")) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        let session: Session = serde_json::from_slice(&raw)?;
        ensure!(
            !Path::new(&session.dir).starts_with(path),
            "folder contains an unfinished upload"
        );
    }
    Ok(())
}

pub(super) fn sweep(state: &AppState, downloads_claimed: bool) -> Result<()> {
    if !state.layout.recovery_dir.join("uploads").try_exists()? {
        return Ok(());
    }
    for item in fs::read_dir(root(state)?)? {
        let item = item?;
        let name = item.file_name();
        let Some(id) = name.to_str().filter(|id| valid(id)) else {
            continue;
        };
        let Some(_guard) = ops::try_lock_resource(&lock_key(id)) else {
            continue;
        };
        if item.file_type()?.is_dir()
            && let Err(err) = expire(&item.path(), downloads_claimed)
        {
            tracing::warn!("upload {id}: {err:#}");
        }
    }
    Ok(())
}
