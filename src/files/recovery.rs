//! File recovery entries live beside, but never include, other panel journals.
//! Only a canonical UUID with a matching record and a complete payload is visible.
mod actions;
mod listing;
mod replacement;

pub(crate) use actions::Request;
pub(super) use actions::restore;
pub(crate) use listing::Query;
pub(super) use replacement::Replacement;

use super::{copy::copy_or_move, editor::text, resolve_mutation, roots, save_copy};
use crate::{ops::rename_exclusive, state::AppState};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::Path};

pub(super) enum Revision<'a> {
    Text(&'a [u8], &'static str),
    Delete,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Deleted,
    Replaced,
    History,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: String,
    path: String,
    time: i64,
    kind: Kind,
    #[serde(default, skip_serializing)]
    encoding: String,
    #[serde(skip_deserializing)]
    is_dir: bool,
    #[serde(skip_deserializing)]
    size: Option<u64>,
}

fn write_record(folder: &Path, id: &str, path: &Path, kind: Kind, encoding: &str) -> Result<i64> {
    let time = jiff::Timestamp::now().as_second();
    let mut meta = json!({
        "id":id,"path":path,"time":time,
        "kind":kind
    });
    if !matches!(encoding, "" | "UTF-8") {
        meta["encoding"] = json!(encoding);
    }
    save_copy(&folder.join("meta.json"), &serde_json::to_vec(&meta)?)?;
    Ok(time)
}

pub(super) fn keep(bin: &Path, path: &Path, revision: Revision<'_>) -> Result<String> {
    ensure!(bin.symlink_metadata()?.is_dir(), "invalid recovery path");
    let (kind, encoding) = match revision {
        Revision::Text(_, enc) => (Kind::History, enc),
        Revision::Delete => (Kind::Deleted, ""),
    };
    if kind == Kind::Deleted {
        let meta = path.symlink_metadata()?;
        ensure!(
            meta.is_file() || meta.is_dir(),
            "cannot recycle links or special files"
        );
        if meta.is_dir() {
            crate::ops::mounts::verify(path, false, &[bin.to_owned()])?;
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let folder = bin.join(&id);
    let mut builder = fs::DirBuilder::new();
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&folder)?;
    let data = folder.join("data");
    let info = folder.join("meta.json");
    let pending = folder.join("writing");
    let result = (|| -> Result<()> {
        write_record(&folder, &id, path, kind, encoding)?;
        match revision {
            Revision::Text(body, _) => save_copy(&pending, body)?,
            Revision::Delete => return copy_or_move(path, &data, true),
        }
        rename_exclusive(&pending, &data)?;
        Ok(())
    })();
    // A cross-device move can publish a complete copy before source cleanup
    // fails. That copy and its metadata must remain available for recovery.
    if result.is_err() && matches!(data.try_exists(), Ok(false)) {
        let _ = fs::remove_file(pending);
        let _ = fs::remove_file(info);
        let _ = fs::remove_dir(folder);
    }
    result.map(|_| id)
}

pub(super) fn purge_deleted(bin: &Path, id: &str) -> Result<()> {
    let record = entry(bin, id)?;
    ensure!(record.kind == Kind::Deleted, "expected a deletion");
    actions::purge(bin, &record)
}

fn entry(bin: &Path, id: &str) -> Result<Record> {
    ensure!(
        uuid::Uuid::parse_str(id)?.to_string() == id,
        "invalid recovery ID"
    );
    let dir = bin.join(id);
    ensure!(
        bin.symlink_metadata()?.is_dir() && dir.symlink_metadata()?.is_dir(),
        "invalid recovery directory"
    );
    let mut record: Record = serde_json::from_str(&text(&dir.join("meta.json"))?)?;
    let data = dir.join("data").symlink_metadata()?;
    ensure!(
        record.id == id
            && record.time >= 0
            && Path::new(&record.path).is_absolute()
            && (data.is_file() || (data.is_dir() && record.kind == Kind::Deleted)),
        "invalid recovery entry"
    );
    record.is_dir = data.is_dir();
    record.size = data.is_file().then_some(data.len());
    Ok(record)
}

pub(super) fn directory(state: &AppState, id: &str) -> Result<std::path::PathBuf> {
    let (_, bin) = roots(state)?;
    ensure!(entry(&bin, id)?.is_dir, "expected a deleted directory");
    let dir = bin.join(id);
    crate::ops::mounts::verify(&dir, false, &[])?;
    Ok(dir.join("data"))
}

pub(crate) fn text_version(state: &AppState, path: &str, id: &str) -> Result<Value> {
    let original = resolve_mutation(state, path, false)?;
    ensure!(original.is_file(), "expected an existing file");
    let (_, bin) = roots(state)?;
    let row = entry(&bin, id)?;
    ensure!(
        row.kind == Kind::History && Path::new(&row.path) == original,
        "no such text version for this file"
    );
    let content = super::editor::decoded(&bin.join(id).join("data"), &row.encoding)?;
    Ok(json!({"content":content}))
}
