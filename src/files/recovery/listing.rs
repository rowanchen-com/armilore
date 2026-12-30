use super::{Kind, Record, entry, roots};
use crate::{
    files::{clean_path_str, resolve_mutation},
    state::AppState,
};
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::Path};

const PAGE_SIZE: usize = 40;

#[derive(Default, Deserialize)]
#[serde(default)]
pub(crate) struct Query {
    kind: Option<Kind>,
    filter: String,
    before: String,
    deleted_ids: bool,
}

impl Query {
    pub(crate) fn history(before: String) -> Self {
        Self {
            kind: Some(Kind::History),
            before,
            ..Self::default()
        }
    }

    pub(crate) fn page(
        self,
        state: &AppState,
        original: Option<&str>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Value> {
        let (_, bin) = roots(state)?;
        let path = original
            .map(|path| resolve_mutation(state, path, false))
            .transpose()?;
        if let Some(path) = &path {
            ensure!(path.is_file(), "expected an existing file");
        }
        let filter = self.filter.trim().to_lowercase();
        let mut counts = BTreeMap::<Kind, usize>::new();
        let mut page = BTreeMap::<String, Record>::new();
        let mut ids = Vec::new();
        let mut total = 0usize;
        let mut start = 0usize;
        for child in fs::read_dir(&bin)? {
            ensure!(!cancelled(), "recovery listing cancelled");
            let child = child?;
            let name = child.file_name();
            let Some(id) = name.to_str().filter(|name| name.len() == 36) else {
                continue;
            };
            let Ok(mut record) = entry(&bin, id) else {
                continue;
            };
            // An explicit clear is confirmed against this precise set of deleted
            // IDs. Uploads, editor history and later deletions cannot be swept up.
            if self.deleted_ids {
                if record.kind == Kind::Deleted {
                    ids.push(Value::String(record.id));
                }
                continue;
            }
            let source = Path::new(&record.path);
            if path.as_deref().is_some_and(|original| source != original) {
                continue;
            }
            record.path = clean_path_str(source);
            if !filter.is_empty() && !record.path.to_lowercase().contains(&filter) {
                continue;
            }
            *counts.entry(record.kind).or_default() += 1;
            if self.kind.is_some_and(|kind| kind != record.kind) {
                continue;
            }
            total += 1;
            // Tie-break by UUID. A cursor remains usable when a newer item
            // was restored, purged or added between two page requests.
            let key = format!("{:020}-{}", record.time, record.id);
            if !self.before.is_empty() && key >= self.before {
                start += 1;
                continue;
            }
            page.insert(key, record);
            if page.len() > PAGE_SIZE {
                page.pop_first();
            }
        }
        if self.deleted_ids {
            return Ok(Value::Array(ids));
        }
        let next = if total > start + page.len() {
            page.first_key_value().map(|(key, _)| key)
        } else {
            None
        };
        Ok(json!({
            "entries":page.values().rev().collect::<Vec<_>>(), "counts":counts,
            "total":total, "start":start, "next":next,
        }))
    }
}
