pub(crate) mod compress;
pub(crate) mod folders;
mod output;
mod payload;
pub(crate) use output::Job as OutputJob;
pub(crate) mod remote;
pub(crate) mod resumable;

use super::{
    WRITER, clean_path_str,
    recovery::Replacement,
    resolve, roots,
    staging::{Published, Staging, replaceable},
};
use crate::{ops, state::AppState};
use anyhow::{Context, Result, ensure};
use payload::Payload;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io, path::PathBuf};

pub(super) const OUTPUT_LOCK: &str = "files:output:";

#[derive(Debug)]
pub(crate) struct ChecksumMismatch;

impl std::fmt::Display for ChecksumMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("upload checksum mismatch")
    }
}
impl std::error::Error for ChecksumMismatch {}

/// Resolves a regular non-symlink file path ready for streaming download.
pub fn resolve_download(state: &AppState, raw: &str) -> Result<(PathBuf, String, u64)> {
    ensure!(!raw.trim().is_empty(), "path required");
    let path = resolve(state, raw, false)?;
    let meta = fs::symlink_metadata(&path)?;
    ensure!(meta.is_file(), "only regular files can be downloaded");
    let name = path
        .file_name()
        .context("invalid filename")?
        .to_string_lossy()
        .into_owned();
    Ok((path, name, meta.len()))
}

#[derive(Deserialize)]
pub(crate) struct UploadQuery {
    #[serde(default)]
    pub(crate) dir: String,
    pub(crate) name: String,
    pub(super) sha256: Option<String>,
    #[serde(default)]
    pub(super) overwrite: bool,
    pub(super) revision: Option<String>,
}

/// Stage the stream beside the target. No writer lock is held during network I/O.
pub(crate) async fn upload<B: AsRef<[u8]>>(
    state: &AppState,
    query: UploadQuery,
    chunks: impl futures_util::Stream<Item = Result<B>>,
    declared: Option<u64>,
) -> Result<Value> {
    use futures_util::StreamExt;
    use tokio::io::{AsyncWriteExt, BufWriter};

    let st = state.clone();
    let UploadQuery {
        dir,
        name,
        overwrite,
        revision,
        sha256,
    } = query;
    if let Some(expected) = &sha256 {
        ensure!(
            expected.len() == 64 && expected.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid SHA-256"
        );
    }
    let (staged, temp, file, capacity) = tokio::task::spawn_blocking(move || -> Result<_> {
        let staged = prepare_upload(&st, &dir, &name, overwrite, revision.as_deref())?;
        // Without a Content-Length, use the actual destination space and
        // leave room for any required recovery copy.
        let capacity = check_space(&st, &staged, declared.unwrap_or_default())?;
        let parent = staged.target.parent().context("invalid upload path")?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let (payload, file) = Payload::create(parent, &id)?;
        Ok((staged, DirectPayload(payload), file, capacity))
    })
    .await??;

    let mut writer = BufWriter::with_capacity(128 * 1024, tokio::fs::File::from_std(file));
    let mut chunks = std::pin::pin!(chunks);
    let mut received = 0_u64;
    let mut digest = sha256.as_ref().map(|_| Sha256::new());
    // Only idle periods time out. A continuously streaming upload can take longer.
    while let Some(chunk) = tokio::time::timeout(std::time::Duration::from_secs(180), chunks.next())
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "upload idle timeout"))?
    {
        let data = chunk?;
        let bytes = data.as_ref();
        received = received
            .checked_add(bytes.len() as u64)
            .context("upload byte count overflow")?;
        ensure!(
            declared.is_none_or(|n| received <= n),
            "upload size changed"
        );
        ensure!(
            received <= capacity,
            io::Error::new(io::ErrorKind::StorageFull, "insufficient destination space")
        );
        if let Some(hash) = &mut digest {
            hash.update(bytes);
        }
        writer.write_all(bytes).await?;
    }
    let actual = digest.map(|hash| hex::encode(hash.finalize()));
    if let (Some(actual), Some(expected)) = (&actual, &sha256) {
        ensure!(actual.eq_ignore_ascii_case(expected), ChecksumMismatch);
    }
    writer.flush().await?;
    writer.get_ref().sync_all().await?;
    let written = writer.get_ref().metadata().await?;
    ensure!(
        written.len() == received && declared.is_none_or(|n| n == received),
        "upload size changed"
    );
    drop(writer);
    let st = state.clone();
    let mut result =
        tokio::task::spawn_blocking(move || staged.commit(&st, temp, &written)).await??;
    if let Some(hash) = actual {
        result["sha256"] = Value::String(hash);
    }
    Ok(result)
}

struct StagedUpload {
    target: PathBuf,
    original: Option<fs::Metadata>,
}

// Own only a file we actually created. Preflight and resumable sessions
// must never unlink an unowned path when their metadata is dropped.
struct DirectPayload(Payload);
impl Drop for DirectPayload {
    fn drop(&mut self) {
        if let Err(e) = self.0.remove() {
            tracing::warn!("cannot clean direct upload: {e}");
        }
    }
}

fn check_space(state: &AppState, staged: &StagedUpload, remaining: u64) -> Result<u64> {
    let dir = staged.target.parent().context("invalid upload path")?;
    let space = ops::archive_space(dir, remaining)?;
    ensure!(
        space.sufficient,
        io::Error::new(io::ErrorKind::StorageFull, "insufficient destination space")
    );
    let capacity = space.payload_limit();
    let Some(original) = &staged.original else {
        return Ok(capacity);
    };
    let bin = crate::files::roots(state)?.1;
    {
        use std::os::unix::fs::MetadataExt;
        if bin.metadata()?.dev() == dir.metadata()?.dev() {
            let available = capacity
                .checked_sub(original.len())
                .filter(|n| *n >= remaining);
            return available.ok_or_else(|| {
                io::Error::new(io::ErrorKind::StorageFull, "insufficient recovery space").into()
            });
        }
    }
    ensure!(
        ops::archive_space(&bin, original.len())?.sufficient,
        io::Error::new(io::ErrorKind::StorageFull, "insufficient recovery space")
    );
    Ok(capacity)
}

fn prepare_upload(
    state: &AppState,
    dir_raw: &str,
    filename: &str,
    overwrite: bool,
    revision: Option<&str>,
) -> Result<StagedUpload> {
    ensure!(filename == filename.trim(), "invalid filename");
    let name = filename;
    super::validate_filename(name)?;

    let (root, bin) = roots(state)?;
    let dir = resolve(state, dir_raw, false)?;
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir(),
        "target is not a directory"
    );

    let target = dir.join(name);
    ensure!(
        target.starts_with(&root) && !target.starts_with(&bin),
        "outside file workspace"
    );

    let original = match fs::symlink_metadata(&target) {
        Ok(meta) => {
            ensure!(
                overwrite && revision.is_some() && replaceable(&meta),
                super::RevisionConflict
            );
            Some(meta)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    // An overwrite decision can wait in the browser queue before any bytes arrive.
    // Keep the decision bound to the file the user actually inspected.
    if let Some(expected) = revision {
        let meta = original.as_ref().ok_or(super::RevisionConflict)?;
        ensure!(
            crate::ops::file_revision(meta)? == expected,
            super::RevisionConflict
        );
    }
    Ok(StagedUpload { target, original })
}

impl StagedUpload {
    // Preparing a large recovery copy must not serialize unrelated uploads.
    // Publication validates both the anchored parent and the original again.
    fn prepare_backup(&self, state: &AppState) -> Result<Option<Replacement>> {
        let Some(before) = &self.original else {
            return Ok(None);
        };
        ensure!(
            resolve(state, &clean_path_str(&self.target), true)? == self.target
                && ops::metadata_unchanged(before, &self.target.symlink_metadata()?)?,
            super::RevisionConflict
        );
        let (_, bin) = roots(state)?;
        Replacement::prepare(&bin, &self.target, before, None).map(Some)
    }

    fn commit(
        self,
        state: &AppState,
        temp: DirectPayload,
        written: &fs::Metadata,
    ) -> Result<Value> {
        let backup = self.prepare_backup(state)?;
        let _lock = WRITER
            .lock()
            .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
        self.publish_locked(state, &temp.0, written, false, backup)
    }

    fn publish_locked(
        &self,
        state: &AppState,
        payload: &Payload,
        written: &fs::Metadata,
        _private: bool,
        backup: Option<Replacement>,
    ) -> Result<Value> {
        // The backup is already on disk. Do not budget for a second copy.
        ensure!(
            self.original.is_some() == backup.is_some(),
            super::RevisionConflict
        );
        if backup.is_none() {
            check_space(state, self, 0)?;
        }
        let target = &self.target;
        ensure!(
            resolve(state, &clean_path_str(target), true)? == *target,
            "upload directory changed"
        );
        let destination = payload.destination(target)?;
        let source = &payload.data();
        let meta = source.symlink_metadata()?;
        ensure!(
            meta.is_file() && crate::ops::metadata_unchanged(written, &meta)?,
            "invalid staged upload"
        );
        if let (Some(before), Some(backup)) = (&self.original, backup) {
            let current = destination.symlink_metadata()?;
            ensure!(
                replaceable(&current) && crate::ops::metadata_unchanged(before, &current)?,
                super::RevisionConflict
            );
            {
                let file = crate::ops::reader::open(source)?;
                super::staging::preserve_permissions(source, &current)?;
                file.sync_all()?;
            }
            // Exchange a second name, never the resumable upload's only
            // payload. This costs no additional copy of the incoming bytes.
            let mut stage = Staging::new(destination.parent().context("invalid upload path")?)?;
            let swap = stage.path().join("payload");
            fs::hard_link(source, &swap)?;
            backup.publish()?;
            stage.replace_file(target, &swap, &destination, before)?;
        } else {
            {
                use std::os::unix::fs::PermissionsExt;
                // Generated archives and remote downloads may contain confidential data.
                let mode = if _private { 0o600 } else { 0o644 };
                fs::set_permissions(source, fs::Permissions::from_mode(mode))?;
            }
            // Linking never overwrites a file created by a concurrent writer.
            if let Err(err) = fs::hard_link(source, &destination) {
                ensure!(
                    err.kind() != io::ErrorKind::AlreadyExists,
                    super::RevisionConflict
                );
                return Err(err.into());
            }
        }
        crate::ops::reader::directory(destination.parent().context("invalid upload path")?)
            .and_then(|dir| dir.sync_all())
            .context(Published)?;
        let published = target.symlink_metadata().context(Published)?;
        ensure!(
            published.is_file() && super::identity(&published) == super::identity(&meta),
            Published
        );
        Ok(
            json!({"path":clean_path_str(target),"name":target.file_name().unwrap_or_default().to_string_lossy(),"size":meta.len()}),
        )
    }
}
