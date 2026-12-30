//! Shared depth-first walk for search and directory statistics.
use crate::{files, state::AppState};
use anyhow::{Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};

struct Directory {
    entries: fs::ReadDir,
    _handle: fs::File,
    identity: (u64, u64),
}

impl Directory {
    fn open(path: &Path, parents: &[Self]) -> Result<Self> {
        let handle = files::staging::directory(path)?;
        let opened = files::staging::anchored(&handle);

        let identity = {
            use std::os::unix::fs::MetadataExt;
            let meta = handle.metadata()?;
            let identity = (meta.dev(), meta.ino());
            ensure!(
                !parents.iter().any(|d| d.identity == identity),
                "recursive mount"
            );
            identity
        };
        Ok(Self {
            entries: fs::read_dir(opened)?,
            _handle: handle,
            identity,
        })
    }
}

pub(super) struct Walk {
    stack: Vec<Directory>,
    path: PathBuf,
    recovery: PathBuf,
    recursive: bool,
    hidden: bool,
    pub(super) skipped: usize,
}

// On Linux the opened path is relative to the parent's held descriptor and
// is valid only until the next call to step. Use the logical path in responses.
pub(super) struct Entry {
    pub(super) path: PathBuf,
    pub(super) opened: PathBuf,
    pub(super) meta: fs::Metadata,
}

impl Walk {
    pub(super) fn new(
        state: &AppState,
        root: &Path,
        recursive: bool,
        hidden: bool,
    ) -> Result<Self> {
        ensure!(root.symlink_metadata()?.is_dir(), "expected a directory");
        Ok(Self {
            stack: vec![Directory::open(root, &[])?],
            path: root.to_owned(),
            recovery: state.layout.recovery_dir.canonicalize()?,
            recursive,
            hidden,
            skipped: 0,
        })
    }

    // Yield even on filtered entries to keep cancellation and scan budgets
    // effective when a directory consists entirely of skipped names.
    pub(super) fn step(&mut self) -> Option<Option<Entry>> {
        loop {
            let dir = self.stack.last_mut()?;
            let Some(next) = dir.entries.next() else {
                self.stack.pop();
                self.path.pop();
                continue;
            };
            let Ok(child) = next else {
                self.skipped += 1;
                return Some(None);
            };
            let name = child.file_name();
            if (!self.hidden && name.as_encoded_bytes().starts_with(b"."))
                || files::internal_entry(Path::new(&name))
            {
                return Some(None);
            }
            let path = self.path.join(&name);
            if path == self.recovery {
                return Some(None);
            }
            let Ok(meta) = child.metadata() else {
                self.skipped += 1;
                return Some(None);
            };
            if !meta.is_dir() && !meta.is_file() {
                return Some(None);
            }
            let opened = child.path();
            if self.recursive && meta.is_dir() {
                match Directory::open(&opened, &self.stack) {
                    Ok(frame) => {
                        self.path.push(name);
                        self.stack.push(frame);
                    }
                    Err(_) => self.skipped += 1,
                }
            }
            return Some(Some(Entry { path, opened, meta }));
        }
    }
}
