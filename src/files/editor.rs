//! Text is edited as UTF-8. Disk revisions and history preserve original bytes. The paged
//! reader never submits its partial window as a replacement for a file.
use super::{
    EditRequest, RevisionConflict, clean_path_str, open_regular, recovery, resolve, staging,
};
use crate::{auth::sha256_hex, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

pub(crate) const EDIT_LIMIT: usize = 10 * 1024 * 1024;

#[derive(Deserialize)]
pub(crate) struct ReadText {
    path: String,
    at: Option<usize>,
    #[serde(default)]
    encoding: String,
    revision: Option<String>,
}

impl ReadText {
    pub(crate) fn read(self, state: &AppState) -> Result<Value> {
        let path = resolve(state, &self.path, false)?;
        let meta = path.symlink_metadata()?;
        if let Some(revision) = self.revision {
            ensure!(ops::file_revision(&meta)? == revision, RevisionConflict);
        }
        let bytes = read_complete(&path, &meta)?;
        let (content, encoding) = super::encoding::decode(&bytes, &self.encoding)?;
        // The preview cursor counts bytes. A CodeMirror position counts
        // UTF-16 units after representing each CRLF as a single line break.
        let cursor = if let Some(at) = self.at {
            ensure!(encoding == "UTF-8", "invalid text cursor");
            let prefix = content.get(..at).context("invalid text cursor")?;
            prefix.encode_utf16().count() - prefix.matches("\r\n").count()
        } else {
            0
        };
        let mut result = json!({
            "path": clean_path_str(&path), "revision": sha256_hex(&bytes),"encoding":encoding,
            "edit_limit": EDIT_LIMIT, "size": content.len(), "cursor":cursor
        });
        result["content"] = Value::String(content);
        Ok(result)
    }
}

pub(super) fn text(path: &Path) -> Result<String> {
    decoded(path, "UTF-8")
}

pub(super) fn decoded(path: &Path, encoding: &str) -> Result<String> {
    Ok(super::encoding::decode(&read_complete(path, &path.symlink_metadata()?)?, encoding)?.0)
}

fn read_complete(path: &Path, meta: &fs::Metadata) -> Result<Vec<u8>> {
    ensure!(meta.is_file(), "expected a regular file");
    ensure!(
        meta.len() <= EDIT_LIMIT as u64,
        "text editing limit exceeded"
    );
    let file = open_regular(path)?;
    ensure!(
        ops::metadata_unchanged(meta, &file.metadata()?)?,
        RevisionConflict
    );
    let mut bytes = Vec::with_capacity(meta.len() as usize + 1);
    (&file).take(meta.len() + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 == meta.len()
            && ops::metadata_unchanged(meta, &file.metadata()?)?
            && ops::metadata_unchanged(meta, &path.symlink_metadata()?)?,
        RevisionConflict
    );
    ensure!(!bytes.contains(&0), "invalid text file");
    Ok(bytes)
}

pub(super) fn save(
    bin: &Path,
    path: &Path,
    req: &EditRequest,
    source: &str,
    encoding: &str,
) -> Result<String> {
    ensure!(
        req.content.len() <= EDIT_LIMIT && !req.content.contains('\0'),
        "invalid text file"
    );
    let meta = path.symlink_metadata()?;
    let old = read_complete(path, &meta)?;
    ensure!(sha256_hex(&old) == req.revision, RevisionConflict);
    let (_, original) = super::encoding::decode(&old, source)?;
    let encoded = super::encoding::encode(&req.content, encoding)?;
    if old == encoded {
        return Ok(req.revision.clone());
    }
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            meta.nlink() == 1 && meta.mode() & 0o7000 == 0,
            "cannot replace linked or special files"
        );
    }
    let parent = path.parent().context("missing parent")?;
    let parent_handle = staging::directory(parent)?;
    let parent = &staging::anchored(&parent_handle);
    let target = parent.join(path.file_name().context("invalid filename")?);
    let stage = staging::Staging::new(parent)?;
    let tmp = stage.path().join("content");
    let mut writer = super::create_private(&tmp)?;
    writer.write_all(&encoded)?;
    staging::preserve_permissions(&tmp, &meta)?;
    writer.sync_all()?;
    drop(writer);

    ensure!(read_complete(&target, &meta)? == old, RevisionConflict);
    recovery::keep(bin, path, recovery::Revision::Text(&old, original))?;
    // A non-panel writer can change the target or replace its parent while
    // history is being synced. Both names must still refer to the original.
    ensure!(
        ops::metadata_unchanged(&meta, &target.symlink_metadata()?)?
            && ops::metadata_unchanged(&meta, &path.symlink_metadata()?)?,
        RevisionConflict
    );
    fs::rename(&tmp, &target)?;
    Ok(sha256_hex(&encoded))
}
