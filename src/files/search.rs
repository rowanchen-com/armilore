//! Workspace search with independent filename and text matches.
use super::{
    resolve,
    walk::{Entry, Walk},
};
use crate::{ops, state::AppState};
use anyhow::{Result, ensure};
use regex_automata::{meta::Regex, util::syntax};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Read;

// A recursive search may open thousands of files. Keep its budget independent of editing.
const LIMIT: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
pub(crate) struct Search {
    dir: String,
    query: String,
    names: bool,
    content: bool,
    show_hidden: bool,
    recursive: bool,
    case_sensitive: bool,
    regex: bool,
    #[serde(default)]
    kind: String,
    extensions: String,
    max_results: usize,
}

#[derive(Default)]
pub(crate) struct SearchResults {
    visited: usize,
    skipped: usize,
    large: usize,
    binary: usize,
    truncated: bool,
    pub(crate) items: Vec<Value>,
}

impl SearchResults {
    pub(crate) fn progress(&self, from: usize) -> Value {
        json!({
            "visited": self.visited, "skipped": self.skipped, "large": self.large,
            "binary": self.binary, "truncated": self.truncated, "count": self.items.len(),
            "items": &self.items[from..],
        })
    }

    fn match_lines(
        &mut self,
        entry: &Entry,
        text: &str,
        matcher: &Regex,
        limit: usize,
        report: &mut impl FnMut(&Self) -> Result<()>,
    ) -> Result<()> {
        let mut revision = None;
        let mut offset = 0;
        for (index, raw) in text.split_inclusive('\n').enumerate() {
            if index.is_multiple_of(2048) {
                report(self)?;
            }
            if self.items.len() >= limit {
                self.truncated = true;
                break;
            }
            let line = raw
                .strip_suffix("\r\n")
                .or_else(|| raw.strip_suffix('\n'))
                .unwrap_or(raw);
            if let Some(found) = matcher.find(line) {
                // Compute one digest only for a text file with a hit. The
                // editor already returns this revision when reading it.
                let revision = revision.get_or_insert_with(|| crate::auth::sha256_hex(text));
                let mut item = super::entry_info(&entry.path, &entry.meta)?;
                item["match_type"] = json!("content");
                item["line"] = json!(index + 1);
                item["content_revision"] = json!(revision);
                mark_match(&mut item, line, found.start()..found.end(), offset);
                self.items.push(item);
            }
            // CodeMirror uses UTF-16 offsets and one position per CRLF.
            offset += raw.encode_utf16().count() - usize::from(raw.ends_with("\r\n"));
        }
        Ok(())
    }
}

// Rust regex ranges are bytes. Both JavaScript snippets and editor selections
// count UTF-16 units, including two units for a supplementary character.
fn mark_match(item: &mut Value, line: &str, range: std::ops::Range<usize>, offset: usize) {
    let before = &line[..range.start];
    let matched = &line[range.start..range.end];
    let after = &line[range.end..];
    let prefix = before.char_indices().rev().nth(59).map_or(0, |(i, _)| i);
    let shown = matched
        .char_indices()
        .nth(120)
        .map_or(matched.len(), |(i, _)| i);
    let suffix = after.char_indices().nth(80).map_or(after.len(), |(i, _)| i);
    let start = offset + before.encode_utf16().count();
    let end = start + matched.encode_utf16().count();
    item["from"] = json!(start);
    item["to"] = json!(end);
    let mut snippet = String::new();
    if prefix != 0 {
        snippet.push('…');
    }
    snippet.push_str(&before[prefix..]);
    let mark = snippet.encode_utf16().count();
    snippet.push_str(&matched[..shown]);
    if shown != matched.len() {
        snippet.push('…');
    }
    item["mark"] = json!([mark, snippet.encode_utf16().count() - mark]);
    snippet.push_str(&after[..suffix]);
    if suffix != after.len() {
        snippet.push('…');
    }
    item["snippet"] = Value::String(snippet);
}

// Keep the existing synchronous GET bounded. Interactive clients use POST and
// can stop the scan at any time, including after the old 8,000-entry boundary.
pub(crate) fn search_workspace(
    state: &AppState,
    dir: &str,
    query: &str,
    content: bool,
    show_hidden: bool,
    max_results: usize,
) -> Result<Value> {
    let result = Search {
        dir: dir.to_owned(),
        query: query.trim().to_owned(),
        names: true,
        content,
        show_hidden,
        recursive: true,
        case_sensitive: false,
        regex: false,
        kind: String::new(),
        extensions: String::new(),
        max_results: max_results.clamp(1, 200),
    }
    .run(state, Some(8_000), |_| Ok(()))?;
    let mut response = result.progress(0);
    response["query"] = json!(query.trim());
    Ok(response)
}

pub(super) fn matcher(input: &str, regex: bool, case_sensitive: bool) -> Result<Regex> {
    ensure!(
        !input.trim().is_empty() && input.chars().count() <= 128,
        "search query must be 1-128 characters"
    );
    let pattern = if regex {
        input.to_owned()
    } else {
        let mut literal = String::new();
        for c in input.chars() {
            if r"\.+*?()|[]{}^$".contains(c) {
                literal.push('\\');
            }
            literal.push(c);
        }
        literal
    };
    Regex::builder()
        .configure(Regex::config().nfa_size_limit(Some(2 * 1024 * 1024)))
        .syntax(syntax::Config::new().case_insensitive(!case_sensitive))
        .build(&pattern)
        .map_err(|_| anyhow::anyhow!("invalid search pattern"))
}

impl Search {
    pub(crate) fn run(
        self,
        state: &AppState,
        walk_limit: Option<usize>,
        mut report: impl FnMut(&SearchResults) -> Result<()>,
    ) -> Result<SearchResults> {
        let start = std::time::Instant::now();
        ensure!(
            matches!(self.kind.as_str(), "" | "file" | "directory")
                && (self.kind != "directory" || self.names),
            "invalid file type filter"
        );
        ensure!(self.names || self.content, "select a search mode");
        let matcher = matcher(&self.query, self.regex, self.case_sensitive)?;
        ensure!(self.extensions.len() <= 512, "extension filter too long");
        let suffixes: Vec<_> = self
            .extensions
            .split([',', ';', '，', ' ', '\t'])
            .map(|s| s.trim().trim_start_matches("*.").trim_start_matches('.'))
            .filter(|s| !s.is_empty() && *s != "*" && *s != "*.*")
            .map(|s| format!(".{}", s.to_lowercase()))
            .collect();
        let limit = self.max_results.clamp(1, 1000);
        let root = resolve(state, &self.dir, false)?;
        let mut walk = Walk::new(state, &root, self.recursive, self.show_hidden)?;
        let mut result = SearchResults::default();
        let mut unreadable = 0;
        let mut buffer = Vec::new();
        while let Some(next) = walk.step() {
            if start.elapsed().as_secs() >= 30
                || result.items.len() >= limit
                || result.visited >= walk_limit.unwrap_or(200_000)
            {
                result.truncated = true;
                break;
            }
            result.skipped = walk.skipped + unreadable;
            if result.visited.is_multiple_of(32) {
                report(&result)?;
            }
            result.visited += 1;
            let Some(entry) = next else { continue };
            if entry.path.to_str().is_none() {
                unreadable += 1;
                continue;
            }
            if (self.kind == "file" && !entry.meta.is_file())
                || (self.kind == "directory" && !entry.meta.is_dir())
            {
                continue;
            }
            let name = entry.path.file_name().unwrap_or_default().to_string_lossy();
            if !suffixes.is_empty() {
                let lower = name.to_lowercase();
                if entry.meta.is_dir() || !suffixes.iter().any(|s| lower.ends_with(s.as_str())) {
                    continue;
                }
            }
            if self.names && matcher.is_match(name.as_ref()) {
                let mut item = super::entry_info(&entry.path, &entry.meta)?;
                item["match_type"] = json!("name");
                item["line"] = json!(0);
                item["snippet"] = json!("");
                result.items.push(item);
            }
            if !self.content || entry.meta.is_dir() || entry.meta.len() == 0 {
                continue;
            }
            if result.items.len() >= limit {
                result.truncated = true;
                break;
            }
            if entry.meta.len() > LIMIT as u64 {
                result.large += 1;
                continue;
            }
            if read_text(&entry, &mut buffer).is_err() {
                unreadable += 1;
                continue;
            }
            let Ok(text) = std::str::from_utf8(&buffer) else {
                result.binary += 1;
                continue;
            };
            if text.as_bytes().contains(&0) {
                result.binary += 1;
                continue;
            }
            // A literal can reject a whole file without decoding each line to
            // UTF-16. Regex anchors, however, must see individual line boundaries.
            if !self.regex && !matcher.is_match(text) {
                report(&result)?;
                continue;
            }
            result.match_lines(&entry, text, &matcher, limit, &mut report)?;
            if result.truncated {
                break;
            }
        }
        result.skipped = walk.skipped + unreadable;
        Ok(result)
    }
}

fn read_text(entry: &Entry, buffer: &mut Vec<u8>) -> Result<()> {
    let file = super::open_regular(&entry.opened)?;
    ensure!(
        ops::metadata_unchanged(&entry.meta, &file.metadata()?)?,
        "file changed"
    );
    buffer.clear();
    (&file).take(LIMIT as u64 + 1).read_to_end(buffer)?;
    ensure!(
        buffer.len() as u64 == entry.meta.len()
            && ops::metadata_unchanged(&entry.meta, &file.metadata()?)?,
        "file changed"
    );
    Ok(())
}
