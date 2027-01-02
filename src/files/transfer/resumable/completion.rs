//! Bind retries to the file actually published. The intent covers a crash or
//! disk error between linking/renaming the payload and writing its receipt.
use super::Upload;
use crate::{
    files::{clean_path_str, identity, resolve, validate_filename},
    ops,
    state::AppState,
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::Path};

#[derive(Debug)]
pub(crate) struct UploadChanged;

impl std::fmt::Display for UploadChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("upload checkpoint or published file changed")
    }
}
impl std::error::Error for UploadChanged {}

#[derive(Serialize, Deserialize)]
pub(super) struct Intent {
    name: String,
    stamp: String,
}

// chmod, link and rename change ctime. Use this stamp only across publication.
// Afterwards the receipt uses the stricter version including ctime.
fn stamp(meta: &fs::Metadata) -> Result<String> {
    Ok(format!(
        "{}:{}:{:?}",
        identity(meta),
        meta.len(),
        meta.modified()?
    ))
}

impl Upload {
    pub(super) fn record_intent(&self, meta: &fs::Metadata) -> Result<Intent> {
        let intent = Intent {
            name: self.session.name.clone(),
            stamp: stamp(meta)?,
        };
        ops::write_atomic(
            &self.dir.join("publishing.json"),
            &serde_json::to_vec(&intent)?,
        )?;
        Ok(intent)
    }

    pub(super) fn confirm(&self, intent: &Intent) -> Result<Value> {
        let target = Path::new(&self.session.dir).join(&intent.name);
        // The private name may be the only surviving link if another writer
        // replaced the destination immediately after publication.
        let published = target.symlink_metadata().map_err(|_| UploadChanged)?;
        ensure!(
            published.is_file() && stamp(&published)? == intent.stamp,
            UploadChanged
        );
        if let Err(e) = self.session.cleanup(&self.dir) {
            tracing::warn!("cannot clean completed upload: {e}");
        }
        let meta = target.symlink_metadata().map_err(|_| UploadChanged)?;
        ensure!(
            meta.is_file() && stamp(&meta)? == intent.stamp,
            UploadChanged
        );
        let result = json!({
            "path": clean_path_str(&target), "name": intent.name,
            "size": meta.len(), "revision": ops::file_revision(&meta)?
        });
        if let Err(e) = ops::write_atomic(
            &self.dir.join("receipt.json"),
            &serde_json::to_vec(&result)?,
        ) {
            tracing::warn!("cannot record completed upload: {e}");
        }
        ensure!(self.session.name == intent.name, UploadChanged);
        Ok(result)
    }

    pub(crate) fn receipt(&self, state: &AppState) -> Result<Option<Value>> {
        let receipt = self.dir.join("receipt.json");
        let publishing = self.dir.join("publishing.json");
        let complete = receipt.try_exists()?;
        if !complete && !publishing.try_exists()? {
            return Ok(None);
        }
        let dir = resolve(state, &self.session.dir, false).map_err(|_| UploadChanged)?;
        ensure!(clean_path_str(&dir) == self.session.dir, UploadChanged);
        if complete {
            let saved: Value = serde_json::from_slice(&crate::ops::reader::bytes(receipt)?)?;
            ensure!(
                saved["path"].as_str() == Some(self.target().as_str())
                    && saved["size"].as_u64() == Some(self.session.size),
                UploadChanged
            );
            let meta = dir
                .join(&self.session.name)
                .symlink_metadata()
                .map_err(|_| UploadChanged)?;
            ensure!(
                meta.is_file()
                    && saved["revision"].as_str() == Some(ops::file_revision(&meta)?.as_str()),
                UploadChanged
            );
            return Ok(Some(saved));
        }

        let intent: Intent = serde_json::from_slice(&crate::ops::reader::bytes(publishing)?)?;
        validate_filename(&intent.name)?;
        if let Ok(meta) = dir.join(&intent.name).symlink_metadata()
            && meta.is_file()
            && stamp(&meta)? == intent.stamp
        {
            return self.confirm(&intent).map(Some);
        }

        // A conflict before publication can be resolved by choosing another
        // name. Only allow this while the same private payload still exists.
        let payload = self.session.payload(&self.dir).map_err(|_| UploadChanged)?;
        let meta = payload
            .data()
            .symlink_metadata()
            .map_err(|_| UploadChanged)?;
        ensure!(
            meta.is_file() && stamp(&meta)? == intent.stamp,
            UploadChanged
        );
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(meta.nlink() == 1, UploadChanged);
        }
        Ok(None)
    }
}
