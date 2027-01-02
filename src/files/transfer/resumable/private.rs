//! A staged input for a job, never a publishable file-manager destination.
//! Both the payload and the checkpoint live in the private recovery directory.
use super::super::payload::Payload;
use super::{CHUNK_BYTES, HASH_BYTES, Session, Upload, owner, storage};
use crate::{
    auth::Principal,
    files::{ChecksumMismatch, open_regular},
    ops,
    state::AppState,
};
use anyhow::{Result, ensure};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek},
};

pub(crate) struct PrivateUpload(Upload);

// Both descriptors remain valid after the private session directory is removed.
pub(crate) struct StagedInput {
    file: File,
    hashes: File,
    size: u64,
}

impl StagedInput {
    /// Verify each committed chunk before handing the file to the importer.
    /// A requested whole-file digest covers the original archive, before extraction.
    pub(crate) fn verify(
        mut self,
        whole_file: bool,
        check_cancel: impl Fn() -> Result<()>,
        mut publish: impl FnMut(u64, u64),
    ) -> Result<(File, Option<String>)> {
        let before = self.file.metadata()?;
        ensure!(before.len() == self.size, ChecksumMismatch);
        let mut block = vec![0u8; 128 * 1024];
        let mut digest: Option<Sha256> = None;
        let mut remaining = self.size;
        let mut last = std::time::Instant::now();
        publish(0, self.size);
        while remaining > 0 {
            let mut chunk = Sha256::new();
            let mut left = remaining.min(CHUNK_BYTES);
            remaining -= left;
            while left > 0 {
                check_cancel()?;
                let n = left.min(block.len() as u64) as usize;
                self.file.read_exact(&mut block[..n])?;
                chunk.update(&block[..n]);
                if let Some(hash) = &mut digest {
                    hash.update(&block[..n]);
                }
                left -= n as u64;
            }
            let mut expected = [0u8; HASH_BYTES as usize];
            self.hashes.read_exact(&mut expected)?;
            // Reuse the first chunk as the prefix of the optional digest.
            if whole_file && digest.is_none() {
                digest = Some(chunk.clone());
            }
            ensure!(chunk.finalize()[..] == expected, ChecksumMismatch);
            if last.elapsed().as_secs() > 0 {
                publish(self.size - remaining, self.size);
                last = std::time::Instant::now();
            }
        }
        // SQL may unlink its staged payload while we read it. That can
        // change ctime, but should never change the length or mtime.
        let after = self.file.metadata()?;
        ensure!(
            after.len() == self.size && before.modified()? == after.modified()?,
            ChecksumMismatch
        );
        self.file.rewind()?;
        Ok((self.file, digest.map(|hash| hex::encode(hash.finalize()))))
    }
}

fn private_owner(user: &Principal) -> String {
    // File-manager owners always begin with a numeric account ID.
    format!("private:{}", owner(user))
}

impl PrivateUpload {
    pub(crate) fn load(state: &AppState, user: &Principal, id: &str) -> Result<Option<Self>> {
        let Some((dir, session)) = storage::load(state, id, &private_owner(user))? else {
            return Ok(None);
        };
        ensure!(
            session.binding.is_some() && session.dir == crate::files::clean_path_str(&dir),
            "invalid private upload"
        );
        Ok(Some(Self(Upload { dir, session })))
    }

    pub(crate) fn pending(
        state: &AppState,
        user: &Principal,
        binding: &str,
    ) -> Result<Option<Value>> {
        for item in fs::read_dir(storage::root(state)?)? {
            let item = item?;
            let name = item.file_name();
            let Some(id) = name.to_str().filter(|id| storage::valid(id)) else {
                continue;
            };
            // Ordinary file uploads stage their data on the destination mount.
            if !item.file_type()?.is_dir() || !item.path().join(Payload::stage_name(id)).is_dir() {
                continue;
            }
            let found = (|| -> Result<Option<Value>> {
                let Some(staged) = Self::load(state, user, id)? else {
                    return Ok(None);
                };
                if !staged.matches(binding) {
                    return Ok(None);
                }
                Ok(Some(staged.0.summary(id)?))
            })();
            match found {
                Ok(None) => continue,
                // A concurrent cancel or successful handoff removes the files.
                Err(e)
                    if e.downcast_ref::<io::Error>()
                        .is_some_and(|e| e.kind() == io::ErrorKind::NotFound) =>
                {
                    continue;
                }
                result => return result,
            }
        }
        Ok(None)
    }

    // The caller serializes creation for this binding. A lost response must
    // lead to the same upload, not a second copy of a large input.
    pub(crate) fn begin(
        state: &AppState,
        user: &Principal,
        binding: String,
        name: String,
        size: u64,
    ) -> Result<Value> {
        ensure!(size > 0 && !binding.is_empty(), "invalid upload");
        if let Some(summary) = Self::pending(state, user, &binding)? {
            return Ok(summary);
        }
        let root = storage::root(state)?;
        ensure!(
            ops::archive_space(&root, size)?.sufficient,
            io::Error::new(io::ErrorKind::StorageFull, "insufficient upload space")
        );
        let id = uuid::Uuid::new_v4().to_string();
        let upload = storage::create(
            state,
            &id,
            Session {
                owner: private_owner(user),
                binding: Some(binding),
                dir: String::new(),
                name,
                source: None,
                size,
                original: None,
                parent: String::new(),
                stage: String::new(),
            },
        )?;
        upload.summary(&id)
    }

    fn matches(&self, binding: &str) -> bool {
        self.0.session.binding.as_deref() == Some(binding)
    }

    pub(crate) fn status(&self, from: u64, part: Option<u64>) -> Result<Value> {
        self.0.status(from, part)
    }

    pub(crate) fn prepare_chunk(self, start: u64, digest: &str) -> Result<super::Chunk> {
        self.0.prepare_chunk(start, digest)
    }

    pub(crate) fn open(&self, binding: &str) -> Result<StagedInput> {
        ensure!(
            self.matches(binding),
            "upload does not match reviewed input"
        );
        let upload = &self.0;
        let hashes = crate::ops::reader::open(upload.dir.join("hashes"))?;
        ensure!(
            upload.offset(&hashes)? == upload.session.size,
            "upload is incomplete"
        );
        let payload = upload.session.payload(&upload.dir)?;
        let file = open_regular(&payload.data())?;
        ensure!(
            file.metadata()?.len() == upload.session.size,
            "incomplete upload payload"
        );
        Ok(StagedInput {
            file,
            hashes,
            size: upload.session.size,
        })
    }

    pub(crate) fn discard(self) -> Result<Value> {
        self.0.discard()
    }
}
