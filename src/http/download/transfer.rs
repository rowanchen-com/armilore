//! Track the server-side progress of one GET, including disconnects. A successful
//! response means that the selected bytes were produced, not that the user saved them.
use crate::db::Database;
use crate::ops::stream::FileRead;
use axum::body::Body;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::io;
use tokio::fs::File;

pub(super) struct Audit {
    pub db: Database,
    pub scope: &'static str,
    pub target: String,
    pub actor: String,
    pub ip: String,
    pub status: &'static str,
}

impl Drop for Audit {
    fn drop(&mut self) {
        self.db.log_operation(
            self.scope,
            "download",
            &self.target,
            &self.actor,
            &self.ip,
            self.status,
        );
    }
}

// A range covering only part of the file can be pinned by metadata, but cannot
// prove a whole-file digest. Do not read the entire backup for every range.
pub(super) fn stream(
    file: File,
    source: FileRead,
    len: u64,
    expected: Option<&str>,
    mut audit: Audit,
) -> Body {
    let full = match &source {
        FileRead::Snapshot(meta) => meta.len() == len,
        FileRead::AppendOnly => true,
    };
    let mut verification = expected
        .filter(|_| full)
        .map(|s| (Sha256::new(), s.to_owned()));
    let mut remaining = len;
    audit.status = if len == 0 { "success" } else { "interrupted" };
    let chunks = crate::ops::stream::file_chunks(file, len, source);
    Body::from_stream(chunks.map(move |result| {
        let bytes = result.inspect_err(|_| audit.status = "failed")?;
        remaining -= bytes.len() as u64;
        if let Some((hash, _)) = &mut verification {
            hash.update(&bytes);
        }
        if remaining == 0 {
            if let Some((hash, digest)) = verification.take()
                && !hex::encode(hash.finalize()).eq_ignore_ascii_case(&digest)
            {
                audit.status = "failed";
                tracing::warn!(target_file = %audit.target, "backup digest mismatch during download");
                return Err(io::Error::new(io::ErrorKind::InvalidData, "backup checksum mismatch"));
            }
            audit.status = if full { "success" } else { "range_sent" };
        }
        Ok(bytes)
    }))
}
