//! Page a live directory by a filename anchor. Keep at most one page on each
//! side of the anchor, even when jumping to a search hit near the end.
use super::{archive, clean_path_str, entry_info, internal_entry, resolve, resumable, roots};
use crate::{auth::Principal, state::AppState};
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cmp::{Ordering, Reverse},
    collections::BinaryHeap,
    fs,
    path::Path,
};

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Sort {
    #[default]
    Name,
    Size,
    Modified,
    Mode,
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Side {
    #[default]
    At,
    Before,
    After,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(crate) struct Listing {
    path: String,
    anchor: String,
    side: Side,
    limit: Option<usize>,
    filter: String,
    hidden: bool,
    locate: bool,
    folders: bool,
    picker: bool,
    sort: Sort,
    descending: bool,
}

#[derive(Eq, PartialEq)]
struct Key {
    name: String,
    folded: String,
    directory: bool,
    value: u64,
    descending: bool,
}

// Compare digit runs by length and then value, without integer overflow.
fn natural(mut a: &[u8], mut b: &[u8]) -> Ordering {
    while let (Some(x), Some(y)) = (a.first(), b.first()) {
        let order = if x.is_ascii_digit() && y.is_ascii_digit() {
            let left = a.iter().take_while(|c| c.is_ascii_digit()).count();
            let right = b.iter().take_while(|c| c.is_ascii_digit()).count();
            let l = &a[..left];
            let r = &b[..right];
            a = &a[left..];
            b = &b[right..];
            let l = &l[l.iter().take_while(|c| **c == b'0').count()..];
            let r = &r[r.iter().take_while(|c| **c == b'0').count()..];
            l.len().cmp(&r.len()).then_with(|| l.cmp(r))
        } else {
            let order = x.cmp(y);
            a = &a[1..];
            b = &b[1..];
            order
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

impl Ord for Key {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .directory
            .cmp(&self.directory)
            .then_with(|| self.descending.cmp(&other.descending))
            .then_with(|| {
                let order = self
                    .value
                    .cmp(&other.value)
                    .then_with(|| natural(self.folded.as_bytes(), other.folded.as_bytes()))
                    .then_with(|| self.name.cmp(&other.name));
                if self.descending {
                    order.reverse()
                } else {
                    order
                }
            })
    }
}

impl PartialOrd for Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn retain<T: Ord>(heap: &mut BinaryHeap<T>, item: T, limit: usize) {
    if heap.len() < limit {
        heap.push(item);
    } else if let Some(mut last) = heap.peek_mut()
        && item < *last
    {
        *last = item;
    }
}

impl Listing {
    fn key(
        &self,
        name: String,
        folded: String,
        ty: fs::FileType,
        metadata: impl FnOnce() -> std::io::Result<fs::Metadata>,
    ) -> Option<Key> {
        if !ty.is_dir() && (self.folders || !ty.is_file()) {
            return None;
        }
        // A directory inode's length is not its contents' byte count. Never
        // recursively scan every folder to sort a single page of files.
        let value = match self.sort {
            Sort::Name => 0,
            Sort::Size if ty.is_dir() => 0,
            Sort::Size => metadata().ok()?.len(),
            Sort::Modified => metadata()
                .ok()?
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            Sort::Mode => {
                use std::os::unix::fs::PermissionsExt;
                u64::from(metadata().ok()?.permissions().mode() & 0o7777)
            }
        };
        Some(Key {
            folded,
            name,
            directory: ty.is_dir(),
            value,
            descending: self.descending,
        })
    }

    fn boundary(&self, dir: &Path, recovery: &Path, filter: &str) -> Option<Key> {
        let name = Path::new(&self.anchor);
        if name.file_name()?.to_str()? != self.anchor || internal_entry(name) {
            return None;
        }
        let folded = self.anchor.to_lowercase();
        if (!self.hidden && self.anchor.starts_with('.'))
            || (!filter.is_empty() && !folded.contains(filter))
        {
            return None;
        }
        let path = dir.join(name);
        if path == recovery {
            return None;
        }
        let meta = path.symlink_metadata().ok()?;
        self.key(self.anchor.clone(), folded, meta.file_type(), || Ok(meta))
    }

    pub(crate) fn read(
        mut self,
        state: &AppState,
        user: &Principal,
        cancelled: impl Fn() -> bool,
    ) -> Result<Value> {
        let limit = self.limit.unwrap_or(100);
        ensure!((1..=200).contains(&limit), "invalid page size");
        let (root, recovery) = roots(state)?;
        let mut dir = resolve(state, &self.path, false)?;
        // Links from completed tasks and app mounts may point at a file. Use its
        // existing sort anchor to return the right page, without reading file data.
        let locate_file = self.locate && !self.picker && !self.folders && dir.is_file();
        if locate_file {
            self.anchor = dir
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| anyhow::anyhow!("invalid filename"))?
                .to_owned();
            self.hidden |= self.anchor.starts_with('.');
            self.side = Side::At;
            self.filter.clear();
            ensure!(
                dir.pop() && dir.starts_with(&root),
                "outside file workspace"
            );
        }
        let filter = self.filter.trim().to_lowercase();
        let anchor = self.boundary(&dir, &recovery, &filter);
        let has_recovery = recovery.parent() == Some(dir.as_path());
        let mut earlier = BinaryHeap::new();
        let mut later = BinaryHeap::new();
        let mut pending = Vec::new();
        let mut rank = 0usize;
        let mut total = 0usize;
        for item in fs::read_dir(&dir)? {
            ensure!(!cancelled(), "directory listing cancelled");
            let item = item?;
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if internal_entry(Path::new(&name)) {
                if !self.picker
                    && let Some(id) = name.strip_prefix(".armilore-upload-")
                    && let Ok(Some(row)) = resumable::pending(state, user, id, &dir)
                {
                    pending.push(row);
                }
                continue;
            }
            if (!self.hidden && name.starts_with('.')) || (has_recovery && item.path() == recovery)
            {
                continue;
            }
            let folded = name.to_lowercase();
            if !filter.is_empty() && !folded.contains(&filter) {
                continue;
            }
            let Ok(ty) = item.file_type() else { continue };
            let Some(key) = self.key(name, folded, ty, || item.metadata()) else {
                continue;
            };
            total += 1;
            if anchor
                .as_ref()
                .is_some_and(|pivot| key < *pivot || (self.side == Side::After && key == *pivot))
            {
                rank += 1;
                retain(&mut earlier, Reverse(key), limit);
            } else {
                retain(&mut later, key, limit);
            }
        }
        let start = match self.side {
            Side::Before => rank.saturating_sub(limit),
            Side::After if rank < total => rank,
            _ => rank.min(total.saturating_sub(1)) / limit * limit,
        };
        let skip = start - (rank - earlier.len());
        let page = earlier
            .into_sorted_vec()
            .into_iter()
            .rev()
            .map(|Reverse(k)| k)
            .chain(later.into_sorted_vec())
            .skip(skip)
            .take(limit);
        let mut rows = Vec::with_capacity(limit);
        for key in page {
            ensure!(!cancelled(), "directory listing cancelled");
            let path = dir.join(&key.name);
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            if meta.is_dir() || meta.is_file() {
                let row = if self.picker {
                    json!({"name":key.name, "is_dir":meta.is_dir(), "size":meta.len()})
                } else {
                    entry_info(&path, &meta)?
                };
                rows.push(row);
            }
        }
        let parent = dir
            .parent()
            .filter(|p| p.starts_with(&root))
            .map(clean_path_str)
            .unwrap_or_default();
        let mut result = json!({
            "path": clean_path_str(&dir), "parent": parent, "start":start, "total":total,
            "more":start + limit < total
        });
        if locate_file {
            let found = rows
                .iter()
                .find(|entry| entry["name"] == self.anchor && entry["is_dir"] == false)
                .ok_or_else(|| anyhow::anyhow!("file changed during lookup"))?;
            result["located"] = found["path"].clone();
        }
        result["entries"] = Value::Array(rows);
        if !self.picker {
            result["supports_chmod"] = json!(true);
            result["archive_formats"] = json!(
                archive::formats::available()
                    .into_iter()
                    .map(|format| format.suffix)
                    .collect::<Vec<_>>()
            );
            result["upload_chunk_bytes"] = json!(resumable::CHUNK_BYTES);
            result["pending_uploads"] = Value::Array(pending);
        }
        Ok(result)
    }
}
