//! Network waits are async. Only the exact upload range is reserved while
//! a request is open, and the session lock only protects its checkpoints.
use super::super::{blocking, file_error};
use super::Slice;
use crate::{
    files::resumable::{self, Chunk},
    http::error::{ApiError, ApiResult},
    ops,
};
use axum::{body::Body, http::StatusCode};
use futures_util::StreamExt;
use std::time::Duration;
use tokio::sync::OwnedMutexGuard;

const BLOCK_BYTES: usize = 128 * 1024;

struct Writer {
    chunk: Chunk,
    buffer: Vec<u8>,
    // The guard moves with each disk write. A disconnect cannot release this
    // offset to a retry while a blocking write is still in flight.
    _range: OwnedMutexGuard<()>,
}

impl Writer {
    async fn flush(mut self, eof: bool) -> Result<Self, ApiError> {
        tokio::task::spawn_blocking(move || -> anyhow::Result<Self> {
            self.chunk.write_block(&self.buffer, eof)?;
            self.buffer.clear();
            Ok(self)
        })
        .await
        .map_err(|err| ApiError::internal(err.to_string()))?
        .map_err(file_error)
    }
}

pub(crate) async fn receive(
    id: String,
    slice: Slice,
    body: Body,
    prepare: impl FnOnce(&str, Slice) -> anyhow::Result<Chunk> + Send + 'static,
) -> ApiResult {
    let key = resumable::lock_key(&id);
    let range = ops::lock_resource(&format!("{key}:part:{}", slice.offset)).await;
    let session = ops::lock_resource(&key).await;
    let mut writer = tokio::task::spawn_blocking(move || {
        let _session = session;
        prepare(&id, slice).map(|chunk| Writer {
            chunk,
            buffer: Vec::new(),
            _range: range,
        })
    })
    .await
    .map_err(|err| ApiError::internal(err.to_string()))?
    .map_err(file_error)?;

    let mut stream = body.into_data_stream();
    // Only idle periods count towards the timeout, never the transfer itself.
    while let Some(frame) = tokio::time::timeout(Duration::from_secs(180), stream.next())
        .await
        .map_err(|_| ApiError {
            status: StatusCode::REQUEST_TIMEOUT,
            message: "upload idle timeout".into(),
        })?
    {
        let bytes = frame.map_err(|_| ApiError::bad_request("cannot read upload chunk"))?;
        let mut remaining = bytes.as_ref();
        while !remaining.is_empty() {
            let take = (BLOCK_BYTES - writer.buffer.len()).min(remaining.len());
            writer.buffer.extend_from_slice(&remaining[..take]);
            remaining = &remaining[take..];
            if writer.buffer.len() == BLOCK_BYTES {
                writer = writer.flush(false).await?;
            }
        }
    }
    // Sync and verify before acquiring the session lock for publication.
    let writer = writer.flush(true).await?;
    let session = ops::lock_resource(&key).await;
    blocking(move || {
        let _guards = (writer._range, session);
        writer.chunk.commit()
    })
    .await
}
