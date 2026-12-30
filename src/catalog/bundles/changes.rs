//! File-level comparisons are only requested by an administrator. No file
//! contents, installation parameters or absolute paths leave the panel.
use super::{CatalogService, visit_tree};
use anyhow::Result;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Change {
    Added,
    Modified,
    Removed,
}

#[derive(Serialize)]
pub(super) struct FileChange {
    path: String,
    kind: Change,
}

#[derive(Default)]
pub(super) struct Files(BTreeMap<String, [u8; 32]>);

impl Files {
    fn remember(&mut self, path: &str, data: &[u8]) {
        self.0.insert(path.to_owned(), Sha256::digest(data).into());
    }

    pub(super) fn archive(
        catalog: &CatalogService,
        package: &str,
        key: &str,
    ) -> Result<(PathBuf, Self)> {
        let mut files = Self::default();
        let dir = catalog.verify_with(package, key, |path, data| files.remember(path, data))?;
        Ok((dir, files))
    }

    pub(super) fn checkout(catalog: &CatalogService, package: &str) -> Result<(String, Self)> {
        let mut files = Self::default();
        let key = visit_tree(catalog.catalog_dir(), package, None, |path, data| {
            files.remember(path, data)
        })?;
        Ok((key, files))
    }

    pub(super) fn changes_to(&self, target: &Self) -> Vec<FileChange> {
        let mut changes = Vec::new();
        for (path, next) in &target.0 {
            let kind = match self.0.get(path) {
                None => Change::Added,
                Some(old) if old != next => Change::Modified,
                Some(_) => continue,
            };
            changes.push(FileChange {
                path: path.clone(),
                kind,
            });
        }
        for path in self.0.keys().filter(|p| !target.0.contains_key(*p)) {
            changes.push(FileChange {
                path: path.clone(),
                kind: Change::Removed,
            });
        }
        changes.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        changes
    }
}
