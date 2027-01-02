//! A replacement is visible in recovery only after the complete old file
//! and its record are both durable. Cancelled preparations leave no entry.
use super::{Kind, write_record};
use crate::{
    files::{
        RevisionConflict,
        staging::{Staging, copy_regular_with_progress, replaceable},
    },
    ops,
};
use anyhow::{Result, ensure};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(in crate::files) struct Replacement {
    stage: Staging,
    destination: PathBuf,
    id: String,
    time: i64,
}

impl Replacement {
    pub(in crate::files) fn prepare(
        bin: &Path,
        path: &Path,
        original: &fs::Metadata,
        progress: Option<&mut dyn FnMut(u64) -> Result<()>>,
    ) -> Result<Self> {
        ensure!(bin.symlink_metadata()?.is_dir(), "invalid recovery path");
        ensure!(replaceable(original), RevisionConflict);
        ensure!(
            ops::archive_space(bin, original.len())?.sufficient,
            io::Error::new(io::ErrorKind::StorageFull, "insufficient recovery space")
        );
        let id = uuid::Uuid::new_v4().to_string();
        let stage = Staging::new(bin)?;
        let time = write_record(stage.path(), &id, path, Kind::Replaced, "")?;
        copy_regular_with_progress(path, &stage.path().join("data"), original, progress)?;
        crate::ops::reader::directory(stage.path())?.sync_all()?;
        Ok(Self {
            stage,
            destination: bin.join(&id),
            id,
            time,
        })
    }

    pub(in crate::files) fn publish(self) -> Result<(String, i64)> {
        self.stage.check()?;
        ops::rename_exclusive(self.stage.path(), &self.destination)?;
        crate::ops::reader::directory(self.destination.parent().ok_or(RevisionConflict)?)?
            .sync_all()?;
        Ok((self.id, self.time))
    }
}
