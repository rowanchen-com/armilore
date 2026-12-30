//! Estimate peak extra allocations by filesystem, including rollback staging.
use crate::config::Layout;
use anyhow::{Context, Result, ensure};
use rusqlite::Connection;
use serde::Serialize;
use std::{collections::BTreeMap, fs};

#[derive(Serialize)]
pub(crate) struct Estimate {
    path: &'static str,
    required: u64,
    available: u64,
    sufficient: bool,
}

impl Estimate {
    pub(super) fn check(&self) -> Result<()> {
        ensure!(
            self.sufficient,
            "insufficient space on the filesystem containing {}: need {} bytes, {} available",
            self.path,
            self.required,
            self.available
        );
        Ok(())
    }
}

/// During the final check the download and both staged executables already
/// occupy space. Only include them when planning a new download.
pub(crate) fn estimate(
    layout: &Layout,
    database: &Connection,
    download: Option<u64>,
) -> Result<Estimate> {
    // Count live pages, including committed WAL pages, without charging for
    // free pages which VACUUM INTO omits.
    let db: u64 = database.query_row(
        "SELECT (page_count - freelist_count) * page_size
         FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()",
        [],
        |row| row.get(0),
    )?;
    let config = fs::metadata(layout.config_path())?.len();
    let mut writes = vec![
        ("panel/recovery", db + config + download.unwrap_or(0)),
        ("panel/data", db),
        ("panel/conf", config),
    ];
    if let Some(size) = download {
        let current = fs::metadata(layout.panel_dir().join("bin/armilore"))?.len();
        writes.push(("panel/bin", current + size));
    }
    let mut disks = BTreeMap::new();
    for (path, bytes) in writes {
        let dir = layout.root.join(path);
        let device = std::os::unix::fs::MetadataExt::dev(&fs::metadata(&dir)?);
        let disk = disks.entry(device).or_insert((path, dir, 0_u64));
        disk.2 += bytes;
    }
    let mut estimates = Vec::new();
    for (path, dir, required) in disks.into_values() {
        let available = crate::ops::free_bytes(&dir)?;
        estimates.push(Estimate {
            path,
            required,
            available,
            sufficient: available >= required,
        });
    }
    estimates
        .into_iter()
        .min_by_key(|disk| i128::from(disk.available) - i128::from(disk.required))
        .context("no update destination")
}
