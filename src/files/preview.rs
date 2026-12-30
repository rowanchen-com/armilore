//! Read bounded text windows by byte cursor. Appends must not shift earlier
//! pages, even when looking backwards in an actively written log.
mod find;
use super::{EDIT_LIMIT, RevisionConflict, identity, open_regular, resolve};
use crate::{ops, state::AppState};
use anyhow::{Result, ensure};
pub(crate) use find::FindText;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Seek, SeekFrom},
    ops::Range,
};

const PAGE_BYTES: u64 = 128 * 1024;
const PAGE_LINES: usize = 500;

#[derive(Deserialize)]
pub(crate) struct TextWindow {
    path: String,
    start: Option<u64>,
    before: Option<u64>,
    seek: Option<u64>,
    #[serde(default)]
    poll: bool,
    snapshot: Option<u64>,
    anchor: Option<String>,
    revision: Option<String>,
}

fn read_at(file: &mut fs::File, start: u64, buf: &mut [u8]) -> Result<()> {
    file.seek(SeekFrom::Start(start))?;
    match file.read_exact(buf) {
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Err(RevisionConflict.into()),
        Err(e) => Err(e.into()),
        Ok(()) => Ok(()),
    }
}

// When a writer truncates and refills the same inode, its size alone can
// look like an append. Check two small samples at the OLD snapshot edges.
fn anchor(file: &mut fs::File, identity: &str, size: u64) -> Result<String> {
    let mut digest = Sha256::new();
    digest.update(identity.as_bytes());
    digest.update(size.to_le_bytes());
    let mut buf = [0; 1024];
    let head = size.min(1024);
    let tail = (size - head).min(1024);
    for (pos, len) in [(0, head), (size - tail, tail)] {
        if len > 0 {
            let sample = &mut buf[..len as usize];
            read_at(file, pos, sample)?;
            digest.update(sample);
        }
    }
    Ok(hex::encode(digest.finalize()))
}

// A requested byte can land inside a character or a CRLF. Show the line
// containing it when nearby, otherwise start at the character itself.
fn seek_start(file: &mut fs::File, target: u64) -> Result<u64> {
    let base = target.saturating_sub(4096);
    let pos = (target - base) as usize;
    let mut buf = [0u8; 4097];
    read_at(file, base, &mut buf[..=pos])?;
    if let Some(line) = buf[..pos].iter().rposition(|&c| c == b'\n') {
        return Ok(base + line as u64 + 1);
    }
    if base == 0 {
        return Ok(0);
    }
    let mut start = pos;
    while start > pos - 3 && buf[start] & 0xc0 == 0x80 {
        start -= 1;
    }
    if buf[start] == b'\n' && buf[start - 1] == b'\r' {
        start -= 1;
    }
    Ok(base + start as u64)
}

impl TextWindow {
    fn bounds(&self, file: &mut fs::File, snapshot: u64) -> Result<(Range<u64>, bool)> {
        ensure!(
            [self.start, self.before, self.seek]
                .into_iter()
                .flatten()
                .count()
                <= 1,
            "conflicting cursors"
        );
        let start = if let Some(target) = self.seek {
            ensure!(target < snapshot, "invalid cursor");
            Some(seek_start(file, target)?)
        } else {
            self.start
        };
        let range = if let Some(start) = start {
            start..start.saturating_add(PAGE_BYTES).min(snapshot)
        } else {
            let end = self.before.unwrap_or(snapshot);
            end.saturating_sub(PAGE_BYTES)..end
        };
        ensure!(
            range.start <= range.end && range.end <= snapshot,
            "invalid cursor"
        );
        Ok((range, start.is_some()))
    }

    pub(crate) fn read(self, state: &AppState) -> Result<Value> {
        let path = resolve(state, &self.path, false)?;
        ensure!(
            path.symlink_metadata()?.is_file(),
            "expected a regular file"
        );
        let mut file = open_regular(&path)?;
        let meta = file.metadata()?;
        let size = meta.len();
        let revision = ops::file_revision(&meta)?;
        let source = identity(&meta);
        let tail = self.start.is_none() && self.before.is_none() && self.seek.is_none();
        if tail
            && self.poll
            && self.snapshot == Some(size)
            && self.revision.as_ref() == Some(&revision)
        {
            // Idle follow polls return no text and perform no content reads.
            return Ok(json!({"unchanged":true}));
        }
        let previous = self.snapshot.unwrap_or(size);
        let snapshot = if tail { size } else { previous };
        let stamp = anchor(&mut file, &source, snapshot.min(size))?;
        let mut replaced = false;
        if self.snapshot.is_some() {
            let continuous = if previous > size {
                false
            } else if previous == size {
                (tail || self.revision.as_ref() == Some(&revision))
                    && self.anchor.as_ref() == Some(&stamp)
            } else if tail {
                self.anchor.as_ref() == Some(&anchor(&mut file, &source, previous)?)
            } else {
                self.anchor.as_ref() == Some(&stamp)
            };
            ensure!(tail || continuous, RevisionConflict);
            replaced = !continuous;
        }

        let (range, forward) = self.bounds(&mut file, snapshot)?;
        // An adjacent byte on either side distinguishes a real line boundary
        // from a long line split by the page byte budget.
        let base = range.start.saturating_sub(1);
        let stop = range.end.saturating_add(1).min(snapshot);
        let mut bytes = vec![0; (stop - base) as usize];
        read_at(&mut file, base, &mut bytes)?;
        let after = path.symlink_metadata()?;
        ensure!(
            ops::metadata_unchanged(&meta, &after)?
                || (after.is_file()
                    && after.len() > size
                    && identity(&after) == source
                    && anchor(&mut file, &source, snapshot)? == stamp),
            RevisionConflict
        );
        let lo = (range.start - base) as usize;
        let hi = (range.end - base) as usize;
        let window = page(&bytes, lo..hi, forward)?;
        let start = base + window.start as u64;
        let end = base + window.end as u64;
        let partial = (start > 0 && bytes[window.start - 1] != b'\n')
            || (end < snapshot && end > start && bytes[window.end - 1] != b'\n');
        let text = std::str::from_utf8(&bytes[window])
            .map_err(|_| anyhow::anyhow!("invalid text file"))?;
        ensure!(!text.contains('\0'), "invalid text file");
        Ok(json!({
            "start":start, "end":end, "snapshot":snapshot, "size":size,
            "anchor":stamp, "revision":revision, "replaced":replaced, "partial":partial,
            "content":text, "edit_limit":EDIT_LIMIT
        }))
    }
}

// Cut on newlines in both directions. If one line spans multiple windows,
// consume it in UTF-8-safe pieces without swallowing bytes or splitting CRLF.
fn page(bytes: &[u8], range: Range<usize>, forward: bool) -> Result<Range<usize>> {
    let Range { mut start, mut end } = range;
    if start == end {
        return Ok(start..end);
    }
    if forward {
        let breaks = (start..end).filter(|&i| bytes[i] == b'\n').take(PAGE_LINES);
        let mut last = None;
        let mut lines = 0;
        for i in breaks {
            last = Some(i + 1);
            lines += 1;
        }
        if lines == PAGE_LINES || end < bytes.len() {
            if let Some(boundary) = last {
                end = boundary;
            } else if end < bytes.len() {
                if bytes[end] == b'\n' && bytes[end - 1] == b'\r' {
                    end -= 1;
                } else {
                    while end > start && bytes[end] & 0xc0 == 0x80 {
                        end -= 1;
                    }
                }
            }
        }
    } else {
        // A trailing newline terminates the final line, it is not an extra row.
        let mut first = None;
        let mut lines = 0;
        for i in (start..end - 1)
            .rev()
            .filter(|&i| bytes[i] == b'\n')
            .take(PAGE_LINES)
        {
            first = Some(i + 1);
            lines += 1;
        }
        if lines == PAGE_LINES || (start > 0 && bytes[start - 1] != b'\n') {
            if let Some(boundary) = first {
                start = boundary;
            } else {
                while start < end && bytes[start] & 0xc0 == 0x80 {
                    start += 1;
                }
                if start > 0 && start < end && bytes[start] == b'\n' && bytes[start - 1] == b'\r' {
                    start += 1;
                }
            }
        }
    }
    ensure!(start < end, "invalid text file");
    Ok(start..end)
}
