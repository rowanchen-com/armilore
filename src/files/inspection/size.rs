use super::Counts;
use crate::{
    files::{self, walk::Walk},
    state::AppState,
};
use anyhow::Result;
use std::{
    path::Path,
    time::{Duration, Instant},
};

// Keep one iterator per level instead of collecting the paths of every child.
// The root is not a subdirectory. Count logical bytes per name, allocated blocks
// once per multiply-linked file. Never follow symlinks or count internal staging.
pub(super) fn measure(
    state: &AppState,
    root: &Path,
    quick: bool,
    mut report: impl FnMut(&Counts) -> Result<()>,
) -> Result<Counts> {
    let mut walk = Walk::new(state, root, true, true)?;
    let mut counts = Counts::default();
    let mut visited = 0usize;
    let start = Instant::now();
    let mut links = std::collections::HashSet::new();
    while let Some(entry) = walk.step() {
        if quick
            && (visited >= files::MAX_SIZE_WALK || start.elapsed() > Duration::from_millis(200))
        {
            counts.truncated = true;
            break;
        }
        visited += 1;
        if visited % 32 == 1 {
            report(&counts)?;
        }
        let Some(entry) = entry else { continue };
        let meta = entry.meta;
        if meta.is_dir() {
            counts.dirs += 1;
        } else {
            counts.files += 1;
            counts.bytes = counts.bytes.saturating_add(meta.len());
            {
                use std::os::unix::fs::MetadataExt;
                if meta.nlink() == 1 || links.insert((meta.dev(), meta.ino())) {
                    counts.allocated = counts
                        .allocated
                        .saturating_add(meta.blocks().saturating_mul(512));
                }
            }
        }
    }
    counts.skipped = walk.skipped as u64;
    counts.truncated |= counts.skipped != 0;
    Ok(counts)
}
