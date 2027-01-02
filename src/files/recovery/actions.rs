use super::{Kind, Record, entry, roots};
use crate::{
    files::{WRITER, clean_path_str, copy::copy_or_move, resolve_mutation, validate_filename},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, io, path::Path};

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Restore,
    Purge,
}

#[derive(Deserialize)]
pub(crate) struct Request {
    action: Action,
    pub(crate) ids: Vec<String>,
    #[serde(default)]
    target: String,
    #[serde(default)]
    replace_revision: String,
    confirm: bool,
}

impl Request {
    pub(crate) fn operation(&self) -> &'static str {
        match self.action {
            Action::Restore => "restore",
            Action::Purge => "purge",
        }
    }

    fn failure_reason(&self, id: &str, path: &str, error: &anyhow::Error) -> &'static str {
        if self.action != Action::Restore || path == id {
            return "other";
        }
        let target = if self.target.is_empty() {
            path
        } else {
            self.target.as_str()
        };
        match error.downcast_ref::<io::Error>().map(io::Error::kind) {
            Some(io::ErrorKind::AlreadyExists) => "occupied",
            Some(io::ErrorKind::NotFound | io::ErrorKind::NotADirectory)
                if !Path::new(target).parent().is_some_and(Path::is_dir) =>
            {
                "missing_parent"
            }
            _ => "other",
        }
    }

    pub(crate) fn run(&self, state: &AppState, cancelled: impl Fn() -> bool) -> Result<Value> {
        ensure!(self.confirm, "confirmation required");
        ensure!((1..=200).contains(&self.ids.len()), "select 1 to 200 items");
        ensure!(
            self.target.is_empty() || (self.ids.len() == 1 && self.action == Action::Restore),
            "invalid restore target"
        );
        ensure!(
            self.replace_revision.is_empty()
                || (!self.target.is_empty() && self.replace_revision.len() == 64),
            "invalid restore revision"
        );
        let mut unique = HashSet::new();
        for id in &self.ids {
            ensure!(
                uuid::Uuid::parse_str(id)?.to_string() == *id && unique.insert(id),
                "invalid or duplicate recovery ID"
            );
        }
        let (_, bin) = roots(state)?;
        let mut failures = Vec::new();
        let mut restored = Vec::new();
        let mut processed = 0usize;
        let mut source = None;
        for id in &self.ids {
            let _writer = WRITER
                .lock()
                .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
            if cancelled() {
                break;
            }
            let mut path = id.clone();
            let outcome = (|| -> Result<()> {
                let record = entry(&bin, id)?;
                path = clean_path_str(Path::new(&record.path));
                match self.action {
                    Action::Purge => purge(&bin, &record),
                    Action::Restore => {
                        restored.push(restore_record(
                            state,
                            &bin,
                            &record,
                            &self.target,
                            &self.replace_revision,
                        )?);
                        Ok(())
                    }
                }
            })();
            if self.ids.len() == 1 {
                source = Some(path.clone());
            }
            if let Err(error) = outcome {
                let reason = self.failure_reason(id, &path, &error);
                failures.push(
                    json!({"id":id, "path":path, "reason":reason, "error":error.to_string()}),
                );
            } else {
                processed += 1;
            }
        }
        Ok(
            json!({"source":source, "processed": processed, "failed":failures.len(), "failures":failures,"restored":restored}),
        )
    }
}

// Only remove the known payload and its metadata. The recovery root also
// contains active uploads and journals that must never be recursively cleared.
pub(super) fn purge(bin: &Path, record: &Record) -> Result<()> {
    let dir = bin.join(&record.id);
    let data = dir.join("data");
    crate::ops::mounts::verify(&dir, false, &[])?;
    if record.is_dir {
        fs::remove_dir_all(data)?;
    } else {
        fs::remove_file(data)?;
    }
    remove_metadata(&dir);
    Ok(())
}

fn remove_metadata(dir: &Path) {
    if let Err(err) = fs::remove_file(dir.join("meta.json")).and_then(|_| fs::remove_dir(dir)) {
        tracing::warn!("cannot remove recovery metadata {}: {err}", dir.display());
    }
}

pub(in crate::files) fn restore(
    state: &AppState,
    bin: &Path,
    id: &str,
    target: &str,
) -> Result<String> {
    restore_record(state, bin, &entry(bin, id)?, target, "")
}

fn restore_record(
    state: &AppState,
    bin: &Path,
    record: &Record,
    destination: &str,
    replace_revision: &str,
) -> Result<String> {
    let folder = bin.join(&record.id);
    let data = folder.join("data");
    let copy = matches!(record.kind, Kind::History | Kind::Replaced);
    let target = if destination.is_empty() {
        let path = resolve_mutation(state, &record.path, true)?;
        if copy {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .context("invalid filename")?;
            let marker = format!(".restored-{}", &record.id[..8]);
            let end =
                name.floor_char_boundary(255usize.saturating_sub(marker.len()).min(name.len()));
            path.with_file_name(format!("{}{marker}", &name[..end]))
        } else {
            path
        }
    } else {
        let path = resolve_mutation(state, destination, true)?;
        validate_filename(
            path.file_name()
                .and_then(|s| s.to_str())
                .context("invalid filename")?,
        )?;
        path
    };
    crate::ops::mounts::verify(&folder, false, &[])?;
    if replace_revision.is_empty() {
        copy_or_move(&data, &target, !copy)?;
    } else {
        crate::files::copy::restore_replacing(&data, &target, !copy, bin, replace_revision)?;
    }
    if !copy {
        remove_metadata(&folder);
    }
    Ok(clean_path_str(&target))
}
