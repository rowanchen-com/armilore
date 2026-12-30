//! Find one literal occurrence in a file snapshot without loading it into
//! the editor. The cursor and the returned range are byte offsets.
use super::{RevisionConflict, TextWindow, anchor, identity, open_regular, read_at, resolve};
use crate::{files::search, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use regex_automata::meta::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::ops::Range;

const BLOCK: u64 = 256 * 1024;

#[derive(Deserialize)]
pub(crate) struct FindText {
    path: String,
    query: String,
    case_sensitive: bool,
    backwards: bool,
    cursor: u64,
    snapshot: u64,
    anchor: String,
    revision: String,
}

impl FindText {
    pub(crate) fn run(
        self,
        state: &AppState,
        mut report: impl FnMut(u64) -> Result<()>,
    ) -> Result<Value> {
        ensure!(self.cursor <= self.snapshot, "invalid search cursor");
        ensure!(
            !self.query.contains(['\n', '\r', '\0']),
            "expected a single line"
        );
        let matcher = search::matcher(&self.query, false, self.case_sensitive)?;
        let path = resolve(state, &self.path, false)?;
        let meta = path.symlink_metadata()?;
        ensure!(meta.is_file(), "expected a regular file");
        let mut file = open_regular(&path)?;
        let version = file.metadata()?;
        let source = identity(&version);
        ensure!(
            ops::metadata_unchanged(&meta, &version)?
                && version.len() >= self.snapshot
                && (version.len() > self.snapshot
                    || ops::file_revision(&version)? == self.revision)
                && anchor(&mut file, &source, self.snapshot)? == self.anchor,
            RevisionConflict
        );

        let mut ranges = [self.cursor..self.snapshot, 0..self.cursor];
        if self.backwards {
            ranges.reverse();
        }
        let mut scanned = 0;
        // Case-insensitive Unicode literals can match a different byte count.
        // Give every block enough trailing context for its last possible start.
        let overlap = self.query.chars().count() as u64 * 4 - 1;
        let mut buffer = vec![0; (BLOCK + overlap) as usize];
        for (pass, mut range) in ranges.into_iter().enumerate() {
            while !range.is_empty() {
                report(scanned)?;
                let block = if self.backwards {
                    let end = range.end;
                    range.end = range.start.max(end.saturating_sub(BLOCK));
                    range.end..end
                } else {
                    let start = range.start;
                    range.start = range.end.min(start.saturating_add(BLOCK));
                    start..range.start
                };
                let stop = self.snapshot.min(block.end.saturating_add(overlap));
                let bytes = &mut buffer[..(stop - block.start) as usize];
                read_at(&mut file, block.start, bytes)?;
                if let Some(hit) = locate(&matcher, bytes, &block, self.backwards) {
                    return self.result(state, &matcher, hit, pass != 0);
                }
                scanned += block.end - block.start;
            }
        }
        // A scan invalidated by rotation is not evidence of "no matches".
        let after = path.symlink_metadata()?;
        ensure!(
            ops::metadata_unchanged(&version, &after)?
                || (after.is_file()
                    && after.len() > version.len()
                    && identity(&after) == source
                    && anchor(&mut file, &source, self.snapshot)? == self.anchor),
            RevisionConflict
        );
        Ok(Value::Null)
    }

    fn result(
        self,
        state: &AppState,
        matcher: &Regex,
        hit: Range<u64>,
        wrapped: bool,
    ) -> Result<Value> {
        let page = TextWindow {
            path: self.path,
            start: None,
            before: None,
            seek: Some(hit.start),
            poll: false,
            snapshot: Some(self.snapshot),
            revision: Some(self.revision),
            anchor: Some(self.anchor),
        }
        .read(state)?;
        let start = page["start"].as_u64().context("missing preview offset")?;
        let content = page["content"].as_str().context("missing preview text")?;
        let lo = (hit.start - start) as usize;
        let hi = (hit.end - start) as usize;
        let matched = content.get(lo..hi).ok_or(RevisionConflict)?;
        // Recheck the exact bytes after reopening the match window. A log can
        // be truncated and rewritten in place while a long scan is running.
        ensure!(
            matcher
                .find(matched)
                .is_some_and(|m| m.start() == 0 && m.end() == matched.len()),
            RevisionConflict
        );
        let from = content[..lo].encode_utf16().count();
        let to = from + matched.encode_utf16().count();
        let mut result = json!({
            "start":hit.start, "end":hit.end, "from":from, "to":to, "wrapped":wrapped,
        });
        result["page"] = page;
        Ok(result)
    }
}

fn locate(
    matcher: &Regex,
    bytes: &[u8],
    block: &Range<u64>,
    backwards: bool,
) -> Option<Range<u64>> {
    // The overlap belongs to the adjacent block. Only accept starts owned
    // by this block, in both directions and on the wrap-around pass.
    let mut hits = matcher
        .find_iter(bytes)
        .take_while(|m| (m.start() as u64) < block.end - block.start);
    let hit = if backwards { hits.last() } else { hits.next() }?;
    Some(block.start + hit.start() as u64..block.start + hit.end() as u64)
}
