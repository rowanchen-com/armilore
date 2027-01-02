//! Independent ranges of the same upload use separate file descriptors.
//! Only a durable, gap-free sequence enters the hash ledger.
use super::{CHUNK_BYTES, HASH_BYTES, Upload, UploadChanged, expires_at};
use crate::{
    files::{self, ChecksumMismatch},
    ops,
};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

type Hash = [u8; HASH_BYTES as usize];

#[derive(serde::Serialize)]
pub(super) struct Ready {
    pub(super) offset: u64,
    sha256: String,
}

pub(crate) struct Chunk {
    upload: Upload,
    hashes: File,
    data: Option<File>,
    start: u64,
    end: u64,
    digest: Hash,
    remaining: u64,
    hasher: Sha256,
}

impl Upload {
    // Only out-of-order chunks need a temporary receipt. The normal sequential
    // path still writes exactly one hash to the existing ledger.
    fn marker(&self, start: u64) -> PathBuf {
        self.dir.join(format!("ready-{start}"))
    }

    fn ready(&self, start: u64) -> Result<Option<Hash>> {
        match crate::ops::reader::bytes(self.marker(start)) {
            Ok(bytes) => Ok(Some(bytes.try_into().map_err(|_| UploadChanged)?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    // Iterate actual receipts, never the number of possible chunks in a
    // large or sparse file. A stale receipt below the prefix is harmless.
    pub(super) fn ready_offsets(&self, prefix: u64) -> Result<Vec<u64>> {
        let mut offsets = Vec::new();
        if prefix >= self.session.size {
            return Ok(offsets);
        }
        for entry in fs::read_dir(&self.dir)? {
            let name = entry?.file_name();
            if let Some(start) = name
                .to_str()
                .and_then(|s| s.strip_prefix("ready-"))
                .and_then(|s| s.parse::<u64>().ok())
                && start > prefix
                && start < self.session.size
                && start.is_multiple_of(CHUNK_BYTES)
            {
                offsets.push(start);
            }
        }
        offsets.sort_unstable();
        Ok(offsets)
    }

    pub(super) fn ready_chunks(&self, offset: u64) -> Result<Vec<Ready>> {
        self.ready_offsets(offset)?
            .into_iter()
            .map(|start| {
                let hash = self.ready(start)?.ok_or(UploadChanged)?;
                Ok(Ready {
                    offset: start,
                    sha256: hex::encode(hash),
                })
            })
            .collect()
    }

    pub(super) fn saved_hash(
        &self,
        hashes: &mut File,
        start: u64,
        prefix: u64,
    ) -> Result<Option<Hash>> {
        if start >= prefix {
            return self.ready(start);
        }
        hashes.seek(SeekFrom::Start(start / CHUNK_BYTES * HASH_BYTES))?;
        let mut hash = Hash::default();
        hashes.read_exact(&mut hash)?;
        Ok(Some(hash))
    }

    // The caller holds both the exact range guard and the session lock here.
    pub(crate) fn prepare_chunk(self, start: u64, digest: &str) -> Result<Chunk> {
        let size = self.session.size;
        ensure!(
            start < size && start.is_multiple_of(CHUNK_BYTES),
            "invalid upload offset"
        );
        let end = start.saturating_add(CHUNK_BYTES).min(size);
        let mut expected = Hash::default();
        hex::decode_to_slice(digest, &mut expected).map_err(|_| ChecksumMismatch)?;
        use std::os::unix::fs::OpenOptionsExt;
        let mut hashes = OpenOptions::new()
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .read(true)
            .write(true)
            .open(self.dir.join("hashes"))?;
        let prefix = self.offset(&hashes)?;
        let saved = self.saved_hash(&mut hashes, start, prefix)?;
        let data = if let Some(hash) = saved {
            ensure!(hash == expected, UploadChanged);
            None
        } else {
            Some(self.open_chunk(start, prefix, end - start)?)
        };
        Ok(Chunk {
            upload: self,
            hashes,
            data,
            start,
            end,
            digest: expected,
            remaining: end - start,
            hasher: Sha256::new(),
        })
    }

    fn open_chunk(&self, start: u64, prefix: u64, length: u64) -> Result<File> {
        let payload = self.session.payload(&self.dir)?;
        let mut options = OpenOptions::new();
        options.write(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut file = options.open(payload.data())?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.len() >= prefix && meta.len() <= self.session.size,
            UploadChanged
        );
        // A higher range can already be on disk. Never truncate its bytes,
        // even when the current request fails or is disconnected.
        ensure!(
            ops::archive_space(Path::new(&self.session.dir), length)?.sufficient,
            io::Error::new(io::ErrorKind::StorageFull, "insufficient upload space")
        );
        file.seek(SeekFrom::Start(start))?;
        Ok(file)
    }
}

impl Chunk {
    pub(crate) fn write_block(&mut self, bytes: &[u8], eof: bool) -> Result<()> {
        self.remaining = self
            .remaining
            .checked_sub(bytes.len() as u64)
            .ok_or_else(|| io::Error::new(io::ErrorKind::FileTooLarge, "oversized upload chunk"))?;
        self.hasher.update(bytes);
        // Even a replay has to match its hash, but never writes committed bytes.
        if let Some(file) = &mut self.data {
            file.write_all(bytes)?;
        }
        if eof {
            ensure!(self.remaining == 0, "incomplete upload chunk");
            ensure!(
                std::mem::take(&mut self.hasher).finalize()[..] == self.digest,
                ChecksumMismatch
            );
            if let Some(file) = &self.data {
                file.sync_data()?;
            }
        }
        Ok(())
    }

    // Re-acquire the session lock before committing. Discard and expiry may
    // have removed the session while the network stream was still in flight.
    pub(crate) fn commit(mut self) -> Result<Value> {
        let current = self
            .upload
            .dir
            .join("hashes")
            .symlink_metadata()
            .map_err(|_| UploadChanged)?;
        ensure!(
            current.is_file()
                && files::identity(&current) == files::identity(&self.hashes.metadata()?),
            UploadChanged
        );
        let prefix = self.upload.offset(&self.hashes)?;
        if let Some(file) = &self.data {
            let payload = self.upload.session.payload(&self.upload.dir)?;
            let meta = payload.data().symlink_metadata()?;
            ensure!(
                meta.is_file()
                    && meta.len() >= self.end
                    && files::identity(&meta) == files::identity(&file.metadata()?)
                    && self.start >= prefix,
                UploadChanged
            );
        }
        if self.start == prefix {
            self.advance()?;
        } else if self.start > prefix && self.data.is_some() {
            ops::write_atomic(&self.upload.marker(self.start), &self.digest)?;
            self.hashes.set_modified(SystemTime::now())?;
        }
        Ok(json!({"offset":self.end,"expires_at":expires_at(&self.hashes)?}))
    }

    fn advance(&mut self) -> Result<()> {
        // A single missing early chunk can unlock many later receipts. Stream
        // hashes in order so memory use does not grow with the gap distance.
        let checkpoint = self.start / CHUNK_BYTES * HASH_BYTES;
        self.hashes.seek(SeekFrom::Start(checkpoint))?;
        let mut next = self.end;
        let result = (|| -> Result<()> {
            let mut out = BufWriter::new(&mut self.hashes);
            out.write_all(&self.digest)?;
            while next < self.upload.session.size {
                let Some(hash) = self.upload.ready(next)? else {
                    break;
                };
                out.write_all(&hash)?;
                next = next
                    .saturating_add(CHUNK_BYTES)
                    .min(self.upload.session.size);
            }
            if next > self.end || self.data.is_none() {
                let payload = self.upload.session.payload(&self.upload.dir)?;
                ensure!(
                    payload.data().symlink_metadata()?.len() >= next,
                    UploadChanged
                );
            }
            out.flush()?;
            out.get_ref().sync_data()?;
            Ok(())
        })();
        if let Err(err) = result {
            if let Err(rollback) = self
                .hashes
                .set_len(checkpoint)
                .and_then(|_| self.hashes.sync_data())
            {
                tracing::error!("cannot roll back upload checkpoint: {rollback}");
            }
            return Err(err);
        }
        // Drop receipts only after the synced prefix supersedes them.
        let mut pos = if self.data.is_none() {
            self.start
        } else {
            self.end
        };
        while pos < next {
            if let Err(err) = fs::remove_file(self.upload.marker(pos)) {
                tracing::warn!("cannot remove merged upload receipt: {err}");
            }
            pos = pos.saturating_add(CHUNK_BYTES);
        }
        Ok(())
    }
}
