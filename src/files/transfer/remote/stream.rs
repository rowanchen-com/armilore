//! Streaming GET with bounded retries. A partial file is reusable only with
//! the same final URL, a strong ETag and a matching Content-Range.
use super::super::output::{CHECK_INTERVAL, Failure, Progress, capacity};
use super::recovery::{Journal, Position};
use crate::{http_client, ops};
use http_body_util::BodyExt;
use hyper::header::{self, HeaderMap};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::SeekFrom,
    path::Path,
    time::{Duration, Instant},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufWriter};
use url::Url;

const MAX_ATTEMPTS: u8 = 4;
fn strong_etag(headers: &HeaderMap) -> Option<&str> {
    let tag = headers.get(header::ETAG)?.to_str().ok()?;
    let value = tag.strip_prefix('"')?.strip_suffix('"')?;
    (tag.len() <= 1024 && value.bytes().all(|b| b >= 0x21 && b != b'"' && b < 0x7f)).then_some(tag)
}

fn range_total(headers: &HeaderMap, offset: u64) -> Option<u64> {
    let (unit, range) = headers
        .get(header::CONTENT_RANGE)?
        .to_str()
        .ok()?
        .split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (bytes, size) = range.split_once('/')?;
    let total = size.parse::<u64>().ok()?;
    let (start, end) = bytes.split_once('-')?;
    (offset < total
        && start.parse::<u64>().ok()? == offset
        && end.parse::<u64>().ok()? == total - 1)
        .then_some(total)
}

struct Transfer<'a> {
    url: &'a Url,
    dir: &'a Path,
    writer: BufWriter<tokio::fs::File>,
    hash: Option<Sha256>,
    progress: &'a mut Progress,
    validator: Option<(Url, String)>,
    retry_after: u64,
    journal: Option<Journal>,
    restarting: bool,
}

impl Transfer<'_> {
    async fn recover(&mut self) -> Result<Option<fs::Metadata>, Failure> {
        let Some(journal) = &self.journal else {
            return Ok(None);
        };
        let file = self.writer.get_mut();
        let meta = file.metadata().await?;
        match journal.position(&meta)? {
            Position::Start => {
                // A source without a strong validator may only be fetched afresh.
                if meta.len() > 0 {
                    file.set_len(0).await?;
                    self.restarting = true;
                }
            }
            Position::Complete { size, revision } => {
                if meta.len() != *size
                    || ops::file_revision(&meta).map_err(|_| Failure::Disk)? != *revision
                {
                    return Err(Failure::Checkpoint);
                }
                self.progress.written = *size;
                self.progress.total = Some(*size);
                return Ok(Some(meta));
            }
            Position::Range {
                written,
                total,
                final_url,
                etag,
            } => {
                if *written == 0
                    || *written > meta.len()
                    || total.is_some_and(|len| len <= *written)
                {
                    return Err(Failure::Checkpoint);
                }
                let origin =
                    http_client::public_endpoint(final_url).map_err(|_| Failure::Checkpoint)?;
                // Discard bytes beyond the last sync. Rebuild SHA state only
                // when the user provided an expected whole-file digest.
                if meta.len() != *written {
                    file.set_len(*written).await?;
                }
                self.progress.written = *written;
                self.progress.total = *total;
                if let Some(hash) = &mut self.hash {
                    let mut block = vec![0u8; 128 * 1024];
                    // Local reads must not affect the network rate or ETA.
                    self.progress.update("[fetch checkingprefix]\n").await;
                    let mut reported = Instant::now();
                    let mut remaining = *written;
                    while remaining > 0 {
                        let n = remaining.min(block.len() as u64) as usize;
                        file.read_exact(&mut block[..n]).await?;
                        hash.update(&block[..n]);
                        remaining -= n as u64;
                        if reported.elapsed() >= Duration::from_secs(1) {
                            let verified = *written - remaining;
                            self.progress
                                .update(&format!("[fetch checkingprefix] {verified} {written}\n"))
                                .await;
                            reported = Instant::now();
                        }
                    }
                }
                file.seek(SeekFrom::Start(*written)).await?;
                self.validator = Some((origin, etag.clone()));
            }
        }
        Ok(None)
    }

    async fn checkpoint(&mut self) -> Result<(), Failure> {
        let (Some(journal), Some((url, etag))) = (&mut self.journal, &self.validator) else {
            return Ok(());
        };
        let written = self.progress.written;
        if self.progress.total == Some(written) || !journal.due(written) {
            return Ok(());
        }
        self.writer.flush().await?;
        self.writer.get_ref().sync_data().await?;
        journal
            .save(Position::Range {
                written,
                total: self.progress.total,
                final_url: url.to_string(),
                etag: etag.clone(),
            })
            .await
    }

    async fn attempt(&mut self) -> Result<(), Failure> {
        let offset = self.progress.written;
        let range = self
            .validator
            .as_ref()
            .filter(|_| offset > 0)
            .map(|(url, etag)| (url, offset, etag.as_str()));
        let (final_url, mut response) =
            http_client::public_download(self.url, http_client::DownloadRequest::Get(range))
                .await
                .map_err(super::network_error)?;
        let status = response.status().as_u16();
        let headers = response.headers();
        if status == 416 && range.is_some() {
            self.validator = None;
            return Err(Failure::Network);
        }
        if !matches!(status, 200 | 206) {
            self.retry_after = headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            return Err(Failure::Status(status));
        }
        if headers
            .get(header::CONTENT_ENCODING)
            .is_some_and(|h| !h.as_bytes().eq_ignore_ascii_case(b"identity"))
        {
            return Err(Failure::Protocol);
        }
        let declared = headers
            .get(header::CONTENT_LENGTH)
            .map(|v| {
                v.to_str()
                    .ok()
                    .and_then(|s| s.parse::<u64>().ok())
                    .ok_or(Failure::Protocol)
            })
            .transpose()?;
        if status == 206 {
            let Some((previous, _, etag)) = range else {
                return Err(Failure::Protocol);
            };
            let total = range_total(headers, offset).ok_or(Failure::Protocol)?;
            if previous != &final_url
                || strong_etag(headers) != Some(etag)
                || self.progress.total.is_some_and(|n| n != total)
                || declared.is_some_and(|n| n != total - offset)
            {
                self.validator = None;
                return Err(Failure::Network);
            }
            self.progress.total = Some(total);
        } else {
            // Range ignored or If-Range no longer matches: restart, never append.
            if headers.contains_key(header::CONTENT_RANGE) {
                return Err(Failure::Protocol);
            }
            if offset > 0 {
                // Retire the old validator durably before changing the payload.
                // A second crash must never associate new bytes with an old ETag.
                if let Some(journal) = &mut self.journal {
                    journal.save(Position::Start).await?;
                }
                self.writer.flush().await?;
                self.writer.seek(SeekFrom::Start(0)).await?;
                self.writer.get_ref().set_len(0).await?;
                if let Some(hash) = &mut self.hash {
                    *hash = Sha256::new();
                }
                self.progress.written = 0;
            }
            self.progress.total = declared;
            self.validator = strong_etag(headers).map(|tag| (final_url, tag.to_owned()));
        }
        let stage = if status == 206 {
            "[fetch resumed]\n"
        } else if offset > 0 || self.restarting {
            "[fetch restarted]\n"
        } else {
            "[fetch running]\n"
        };
        self.progress.update(stage).await;
        let mut left = capacity(self.dir).await?;
        let mut until_check = CHECK_INTERVAL;
        if self
            .progress
            .total
            .is_some_and(|n| n - self.progress.written > left)
        {
            return Err(Failure::Space);
        }
        loop {
            // A stalled stream must not keep advertising the last measured speed.
            // Update the task once per stall, without polling SQLite while idle.
            let frame = response.body_mut().frame();
            tokio::pin!(frame);
            let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
            let (frame, waited) =
                match tokio::time::timeout(Duration::from_secs(4), &mut frame).await {
                    Ok(result) => (result, false),
                    Err(_) => {
                        self.progress.update("[fetch waiting]\n").await;
                        let next = tokio::time::timeout_at(deadline, frame)
                            .await
                            .map_err(|_| Failure::Stalled)?;
                        (next, true)
                    }
                };
            let Some(frame) = frame else { break };
            let frame = frame.map_err(|_| Failure::Network)?;
            let Some(bytes) = frame.data_ref() else {
                continue;
            };
            let n = bytes.len() as u64;
            let next = self
                .progress
                .written
                .checked_add(n)
                .ok_or(Failure::Protocol)?;
            if self.progress.total.is_some_and(|total| next > total) {
                return Err(Failure::Protocol);
            }
            if until_check < n {
                left = capacity(self.dir).await?;
                until_check = CHECK_INTERVAL;
            }
            left = left.checked_sub(n).ok_or(Failure::Space)?;
            until_check = until_check.saturating_sub(n);
            self.writer.write_all(bytes).await?;
            if let Some(hash) = &mut self.hash {
                hash.update(bytes);
            }
            self.progress.written = next;
            self.checkpoint().await?;
            self.progress.update(if waited { stage } else { "" }).await;
        }
        if self
            .progress
            .total
            .is_some_and(|n| n != self.progress.written)
        {
            return Err(Failure::Network);
        }
        self.writer.flush().await?;
        self.writer.get_ref().sync_all().await?;
        Ok(())
    }
}

pub(in crate::files::transfer) async fn receive(
    url: &Url,
    dir: &Path,
    file: fs::File,
    progress: &mut Progress,
    expected: &str,
    journal: Option<Journal>,
) -> Result<fs::Metadata, Failure> {
    let mut transfer = Transfer {
        url,
        dir,
        writer: BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file)),
        hash: (!expected.is_empty()).then(Sha256::new),
        progress,
        validator: None,
        retry_after: 0,
        journal,
        restarting: false,
    };
    if let Some(meta) = transfer.recover().await? {
        return Ok(meta);
    }
    for attempt in 1..=MAX_ATTEMPTS {
        transfer.progress.attempt = attempt;
        transfer.progress.update("[fetch connecting]\n").await;
        transfer.retry_after = 0;
        match transfer.attempt().await {
            Ok(()) => {
                if let Some(hash) = transfer.hash
                    && hex::encode(hash.finalize()) != expected
                {
                    return Err(Failure::Checksum);
                }
                let meta = transfer.writer.get_ref().metadata().await?;
                if let Some(journal) = &mut transfer.journal {
                    journal
                        .save(Position::Complete {
                            size: transfer.progress.written,
                            revision: ops::file_revision(&meta).map_err(|_| Failure::Disk)?,
                        })
                        .await?;
                }
                return Ok(meta);
            }
            Err(error)
                if error.temporary() && attempt < MAX_ATTEMPTS && transfer.retry_after <= 30 =>
            {
                // Drain pending bytes before advertising the next Range offset
                // or reserving space for the rest of the file.
                transfer.writer.flush().await?;
                let delay = transfer.retry_after.max(1 << (attempt - 1));
                transfer
                    .progress
                    .update(&format!("[fetch retry] {delay}\n"))
                    .await;
                tokio::time::sleep(Duration::from_secs(delay)).await;
            }
            Err(error) => return Err(error),
        }
    }
    Err(Failure::Network)
}
