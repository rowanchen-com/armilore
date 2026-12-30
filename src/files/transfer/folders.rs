//! Resolve upload conflicts at the destination and prepare optional subdirectories.
//! Every file still passes through the ordinary revision and publication checks.
use crate::files::{WRITER, clean_path_str, entry_info, resolve, roots, validate_filename};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, io::ErrorKind, path::Path};

#[derive(Deserialize)]
pub(crate) struct Request {
    pub(crate) dir: String,
    folders: Vec<Folder>,
    // Uploads and new outputs can separate failed folders from valid ones.
    // Restore, extraction and batch moves require a complete preflight.
    #[serde(default)]
    partial: bool,
    #[serde(default)]
    include_space: bool,
}

#[derive(Deserialize)]
struct Folder {
    relative: String,
    names: Vec<String>,
}

impl Request {
    pub(crate) fn creates_directories(&self) -> bool {
        self.folders.iter().any(|f| !f.relative.is_empty())
    }

    pub(crate) fn prepare(&self, state: &AppState) -> Result<Value> {
        ensure!(
            (1..=64).contains(&self.folders.len()),
            "invalid directory batch"
        );
        ensure!(
            self.folders.iter().map(|f| f.names.len()).sum::<usize>() <= 512,
            "too many names"
        );
        if !self.partial {
            for folder in &self.folders {
                folder.validate()?;
                for name in &folder.names {
                    validate_filename(name)?;
                }
            }
        }
        let _writer = self
            .creates_directories()
            .then(|| WRITER.lock())
            .transpose()
            .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
        let base = resolve(state, &self.dir, false)?;
        ensure!(base.is_dir(), "destination must be a directory");
        let (_, recovery) = roots(state)?;
        let reserved = self
            .partial
            .then(|| crate::ops::busy_resources(super::OUTPUT_LOCK));
        let capacity = if self.include_space && !self.creates_directories() {
            crate::ops::archive_space(&base, 0)
                .ok()
                .map(|s| s.payload_limit())
        } else {
            None
        };
        self.folders
            .iter()
            .map(|folder| {
                if let Some(reserved) = &reserved {
                    let result = folder
                        .validate()
                        .and_then(|_| folder.prepare(&base, &recovery, Some(reserved)));
                    return Ok(match result {
                        Ok(mut value) => {
                            if let Some(limit) = capacity {
                                value["capacity"] = json!(limit);
                            }
                            value
                        }
                        Err(error) => {
                            let reason = match error
                                .downcast_ref::<std::io::Error>()
                                .map(std::io::Error::kind)
                            {
                                Some(ErrorKind::NotADirectory | ErrorKind::AlreadyExists) => {
                                    "occupied"
                                }
                                Some(
                                    ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem,
                                ) => "denied",
                                Some(ErrorKind::StorageFull) => "space",
                                _ => "other",
                            };
                            json!({"error": error.to_string(), "reason": reason})
                        }
                    });
                }
                folder
                    .prepare(&base, &recovery, None)
                    .with_context(|| format!("cannot prepare upload folder {}", folder.relative))
            })
            .collect::<Result<Vec<_>>>()
            .map(Value::Array)
    }
}

impl Folder {
    fn validate(&self) -> Result<()> {
        ensure!(self.relative.len() <= 4096, "directory path too long");
        if !self.relative.is_empty() {
            for part in self.relative.split('/') {
                validate_filename(part)?;
            }
        }
        Ok(())
    }

    fn prepare(
        &self,
        base: &Path,
        recovery: &Path,
        reserved: Option<&HashSet<String>>,
    ) -> Result<Value> {
        let mut path = base.to_owned();
        let mut parent = crate::files::staging::directory(base)?;
        // Empty relative path inspects the current directory without creating it.
        for component in self.relative.split_terminator('/') {
            path.push(component);
            ensure!(!path.starts_with(recovery), "protected directory");
            let next = crate::files::staging::anchored(&parent).join(component);
            if let Err(err) = fs::create_dir(&next)
                && err.kind() != ErrorKind::AlreadyExists
            {
                return Err(err.into());
            }
            // Reopen even existing children through the held parent and reject
            // symlinks, regular files and non-directory special files.
            {
                parent = crate::files::staging::directory(&next)?;
            }
        }
        ensure!(path.canonicalize()? == path, "destination changed");
        let inspect = crate::files::staging::anchored(&parent);
        let mut existing = Vec::new();
        let mut blocked = Vec::new();
        for name in &self.names {
            if reserved.is_some_and(|paths| {
                !paths.is_empty() && paths.contains(&clean_path_str(&path.join(name)))
            }) {
                blocked.push(name);
                continue;
            }
            match inspect_name(&path, &inspect, name, recovery, reserved.is_some()) {
                Ok(Some(entry)) => existing.push(entry),
                Ok(None) => {}
                // Unavailable names are always occupied. Never expose a link's
                // target or offer to replace an entry we could not inspect.
                Err(err) if reserved.is_some() && !err.is::<std::io::Error>() => blocked.push(name),
                Err(err) => return Err(err),
            }
        }
        Ok(json!({"path":clean_path_str(&path), "entries":existing, "blocked":blocked}))
    }
}

fn inspect_name(
    base: &Path,
    directory: &Path,
    name: &str,
    recovery: &Path,
    for_upload: bool,
) -> Result<Option<Value>> {
    validate_filename(name)?;
    let child = base.join(name);
    ensure!(!child.starts_with(recovery), "protected directory");
    match directory.join(name).symlink_metadata() {
        Ok(meta) => {
            let allowed = if for_upload {
                super::replaceable(&meta)
            } else {
                meta.is_file()
            };
            ensure!(meta.is_dir() || allowed, "unsupported destination");
            Ok(Some(entry_info(&child, &meta)?))
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}
