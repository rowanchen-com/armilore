//! A synced prefix ledger plus receipts for independently verified
//! chunks. A missing range can never advance the publishable byte count.
mod chunk;
pub(crate) use chunk::Chunk;
mod completion;
mod output;
mod private;
pub(super) use output::OutputStage;
pub(crate) use private::{PrivateUpload, StagedInput};
mod storage;
pub(crate) use completion::UploadChanged;

use super::{check_space, clean_path_str, prepare_upload};
use crate::{auth::Principal, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

pub(crate) const CHUNK_BYTES: u64 = 5 * 1024 * 1024;
const HASH_BYTES: u64 = 32;

#[derive(Deserialize)]
pub(crate) struct Start {
    dir: String,
    name: String,
    source: Option<String>,
    size: u64,
    #[serde(default)]
    overwrite: bool,
    revision: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Session {
    owner: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binding: Option<String>,
    dir: String,
    name: String,
    source: Option<String>,
    size: u64,
    original: Option<String>,
    parent: String,
    stage: String,
}

fn owner(user: &Principal) -> String {
    format!("{}:{}", user.id, user.username)
}

pub(crate) fn lock_key(id: &str) -> String {
    format!("files:upload:{id}")
}

pub(crate) fn start(state: &AppState, user: &Principal, id: &str, req: Start) -> Result<Value> {
    ensure!(req.size > 0, "expected a non-empty file");
    if let Some(source) = &req.source {
        crate::files::validate_filename(source)?;
    }
    // A lost start response may be replayed only by the original owner for
    // the same destination and overwrite decision. Never reset its progress.
    let upload = if let Some(existing) = Upload::load(state, id, user)? {
        let s = &existing.session;
        ensure!(
            s.binding.is_none()
                && s.dir == req.dir
                && s.name == req.name
                && s.source == req.source
                && s.size == req.size
                && s.original == req.revision
                && s.original.is_some() == req.overwrite
                && !existing.dir.join("receipt.json").try_exists()?,
            UploadChanged
        );
        existing
    } else {
        ensure!(!storage::root(state)?.join(id).try_exists()?, UploadChanged);
        create(state, id, owner(user), req)?
    };
    let mut result = upload.summary(id)?;
    result["chunk_size"] = json!(CHUNK_BYTES);
    Ok(result)
}

fn create(state: &AppState, id: &str, owner: String, req: Start) -> Result<Upload> {
    let _writer = super::WRITER
        .lock()
        .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
    let staged = prepare_upload(
        state,
        &req.dir,
        &req.name,
        req.overwrite,
        req.revision.as_deref(),
    )?;
    check_space(state, &staged, req.size)?;
    let dir = staged.target.parent().context("invalid upload path")?;
    let session = Session {
        owner,
        binding: None,
        dir: clean_path_str(dir),
        name: req.name,
        source: req.source,
        size: req.size,
        original: staged
            .original
            .as_ref()
            .map(ops::file_revision)
            .transpose()?,
        parent: String::new(),
        stage: String::new(),
    };
    storage::create(state, id, session)
}

pub(crate) struct Upload {
    dir: PathBuf,
    session: Session,
}

pub(crate) fn pending(
    state: &AppState,
    user: &Principal,
    id: &str,
    parent: &Path,
) -> Result<Option<Value>> {
    // Directory listings must not expose an in-flight checkpoint between
    // its write and sync. They must not wait for a slow connection either.
    let Some(_guard) = ops::try_lock_resource(&lock_key(id)) else {
        return Ok(None);
    };
    let Some(upload) = Upload::load(state, id, user)? else {
        return Ok(None);
    };
    if upload.session.dir != clean_path_str(parent)
        || upload.dir.join("receipt.json").try_exists()?
    {
        return Ok(None);
    }
    Ok(Some(upload.summary(id)?))
}

fn expires_at(hashes: &File) -> Result<u64> {
    let modified = hashes
        .metadata()?
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs();
    Ok(modified.saturating_add(storage::RETENTION.as_secs()))
}

impl Upload {
    fn summary(&self, id: &str) -> Result<Value> {
        let hashes = crate::ops::reader::open(self.dir.join("hashes"))?;
        let offset = self.offset(&hashes)?;
        let received = self
            .ready_offsets(offset)?
            .into_iter()
            .fold(offset, |sum, start| {
                sum + (self.session.size - start).min(CHUNK_BYTES)
            });
        Ok(json!({
            "id":id,
            "received":received,
            "name":self.session.name,
            "source":self.session.source,
            "size":self.session.size,
            "offset":offset,
            "expires_at":expires_at(&hashes)?,
        }))
    }

    pub(crate) fn load(state: &AppState, id: &str, user: &Principal) -> Result<Option<Self>> {
        Ok(storage::load(state, id, &owner(user))?.map(|(dir, session)| Self { dir, session }))
    }

    pub(crate) fn target(&self) -> String {
        clean_path_str(&Path::new(&self.session.dir).join(&self.session.name))
    }

    fn offset(&self, hashes: &File) -> Result<u64> {
        let chunks = hashes.metadata()?.len() / HASH_BYTES;
        ensure!(
            chunks <= self.session.size.div_ceil(CHUNK_BYTES),
            "invalid upload checkpoint"
        );
        Ok(chunks.saturating_mul(CHUNK_BYTES).min(self.session.size))
    }

    pub(crate) fn status(&self, from: u64, part: Option<u64>) -> Result<Value> {
        let mut hashes = crate::ops::reader::open(self.dir.join("hashes"))?;
        let offset = self.offset(&hashes)?;
        let completed = self.dir.join("receipt.json").try_exists()?;
        let mut status = json!({
            "name": self.session.name, "size": self.session.size,
            "chunk_size": CHUNK_BYTES, "offset": offset,
            "completed": completed, "expires_at": expires_at(&hashes)?,
        });
        if let Some(binding) = &self.session.binding {
            status["binding"] = json!(binding);
        } else {
            status["dir"] = json!(self.session.dir);
        }

        let mut end = offset;
        if let Some(start) = part {
            // A lost acknowledgement needs exactly one digest, even if many
            // other requests have finished since the original request.
            ensure!(
                start < self.session.size && start.is_multiple_of(CHUNK_BYTES),
                "invalid upload offset"
            );
            let hash = self.saved_hash(&mut hashes, start, offset)?;
            if hash.is_some() {
                end = end.max(start.saturating_add(CHUNK_BYTES).min(self.session.size));
            }
            status["part"] = json!(start);
            status["sha256"] = json!(hash.map(hex::encode));
        } else {
            ensure!(
                from <= offset && (from.is_multiple_of(CHUNK_BYTES) || from == self.session.size),
                "invalid checkpoint offset"
            );
            let remaining = (offset - from).div_ceil(CHUNK_BYTES);
            let count = remaining.min(128);
            hashes.seek(SeekFrom::Start(from / CHUNK_BYTES * HASH_BYTES))?;
            let mut bytes = vec![0; (count * HASH_BYTES) as usize];
            hashes.read_exact(&mut bytes)?;
            let (digests, _) = bytes.as_chunks::<{ HASH_BYTES as usize }>();
            let page: Vec<String> = digests.iter().map(hex::encode).collect();
            status["hashes"] = json!(page);
            // The client consumes out-of-order receipts only on the last page.
            if remaining == count {
                let ready = self.ready_chunks(offset)?;
                if let Some(last) = ready.last() {
                    end = last
                        .offset
                        .saturating_add(CHUNK_BYTES)
                        .min(self.session.size);
                }
                status["ready"] = json!(ready);
            }
        }
        if !completed && !self.dir.join("publishing.json").try_exists()? {
            let payload = self.session.payload(&self.dir).map_err(|_| UploadChanged)?;
            let meta = payload
                .data()
                .symlink_metadata()
                .map_err(|_| UploadChanged)?;
            ensure!(meta.is_file() && meta.len() >= end, UploadChanged);
        }
        Ok(status)
    }

    // A new choice after a conflict applies only to this finish request. Keep the
    // private payload anchored in its original directory, even on a rename.
    pub(crate) fn select_destination(
        &mut self,
        name: String,
        revision: Option<String>,
    ) -> Result<()> {
        crate::files::validate_filename(&name)?;
        self.session.name = name;
        self.session.original = revision;
        Ok(())
    }

    pub(crate) fn finish(&self, state: &AppState) -> Result<Value> {
        let s = &self.session;
        let hashes = crate::ops::reader::open(self.dir.join("hashes"))?;
        ensure!(self.offset(&hashes)? == s.size, "upload is incomplete");
        self.publish(state, s.size, None)
    }

    fn publish(
        &self,
        state: &AppState,
        bytes: u64,
        written: Option<&fs::Metadata>,
    ) -> Result<Value> {
        let s = &self.session;

        let staged = prepare_upload(
            state,
            &s.dir,
            &s.name,
            s.original.is_some(),
            s.original.as_deref(),
        )?;
        let dir = staged.target.parent().context("invalid upload path")?;
        ensure!(clean_path_str(dir) == s.dir, "upload directory changed");
        let backup = staged.prepare_backup(state)?;
        let _writer = super::WRITER
            .lock()
            .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
        let payload = s.payload(&self.dir)?;
        let source = payload.data();
        let meta = source.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() == bytes,
            "incomplete upload payload"
        );
        // Background tasks own the staging directory until OutputStage drops.
        if let Some(saved) = written {
            ensure!(
                ops::metadata_unchanged(saved, &meta)?,
                "download staging file changed"
            );
            return staged.publish_locked(state, &payload, &meta, true, backup);
        }
        let intent = self.record_intent(&meta)?;
        staged.publish_locked(state, &payload, &meta, false, backup)?;
        self.confirm(&intent)
    }

    pub(crate) fn discard(self) -> Result<Value> {
        self.session.cleanup(&self.dir)?;
        fs::remove_dir_all(self.dir)?;
        Ok(json!({"discarded":true}))
    }
}

pub(crate) fn ensure_idle_subtree(state: &AppState, path: &Path) -> Result<()> {
    storage::ensure_idle_subtree(state, path)
}

pub(crate) fn start_cleanup(state: AppState, downloads_claimed: bool) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            interval.tick().await;
            let state = state.clone();
            match tokio::task::spawn_blocking(move || storage::sweep(&state, downloads_claimed))
                .await
            {
                Ok(Ok(())) => (),
                Ok(Err(err)) => tracing::warn!("upload cleanup: {err:#}"),
                Err(err) => tracing::warn!("upload cleanup worker: {err}"),
            }
        }
    });
}
