//! Build a private tree next to the destination, then publish it without replacement.
//! Directory descriptors anchor traversal even if an application renames a subtree.
use super::staging::{
    Staging, anchored, copy_regular_with_progress, directory, ensure_absent, preserve_permissions,
};
use crate::ops::{metadata_unchanged, rename_exclusive};
use anyhow::{Context, Result, ensure};
use std::{
    collections::BTreeSet,
    fs::{self, File, FileTimes},
    os::{fd::AsRawFd, unix::fs::MetadataExt},
    path::{Component, Path, PathBuf},
    time::{Duration, Instant},
};

fn open_source(parent: &File, relative: &Path) -> Result<File> {
    let mut current = parent.try_clone()?;
    for part in relative.components() {
        let Component::Normal(name) = part else {
            anyhow::bail!("invalid source directory")
        };
        current = directory(&anchored(&current).join(name))?;
    }
    Ok(current)
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Totals {
    pub files: u64,
    pub bytes: u64,
    pub skipped: u64,
    directories: u64,
    blocks: u128,
}

// Query the actual destination filesystem, including a separate mount or overlay.
// Space is checked again by the write itself. A successful estimate is not a reservation.
struct Capacity {
    unit: u128,
    blocks: u128,
    inodes: Option<u128>,
}
impl Capacity {
    fn read(base: &File) -> Result<Self> {
        let mut data = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        // SAFETY: base is live and fstatvfs writes a complete struct only on success.
        if unsafe { libc::fstatvfs(base.as_raw_fd(), data.as_mut_ptr()) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // SAFETY: fstatvfs returned success above.
        let data = unsafe { data.assume_init() };
        let unit = if data.f_frsize > 0 {
            data.f_frsize
        } else {
            data.f_bsize
        };
        ensure!(unit > 0, "unknown filesystem block size");
        Ok(Self {
            unit: u128::from(unit),
            blocks: u128::from(data.f_bavail),
            inodes: (data.f_files > 0).then_some(u128::from(data.f_favail)),
        })
    }
    fn check(&self, expected: Totals) -> Result<()> {
        let needed = expected.blocks + u128::from(expected.directories);
        ensure!(
            self.blocks >= needed,
            "insufficient disk space for site files: need approximately {} bytes, {} available",
            needed * self.unit,
            self.blocks * self.unit
        );
        if let Some(inodes) = self.inodes {
            ensure!(
                inodes >= u128::from(expected.files) + u128::from(expected.directories),
                "insufficient filesystem inodes for site files"
            );
        }
        Ok(())
    }
}

type Report<'a> = dyn Fn(Totals, Option<Totals>) + 'a;

struct Walker<'a> {
    excluded: &'a BTreeSet<String>,
    unit: u128,
    expected: Option<Totals>,
    task: i64,
    device: u64,
    totals: Totals,
    last_report: Instant,
    progress: &'a Report<'a>,
}

impl Walker<'_> {
    fn checkpoint(&mut self, partial: u64) -> Result<()> {
        if crate::tasks::flags(self.task).1 {
            return Err(crate::tasks::Cancelled.into());
        }
        if self.last_report.elapsed() >= Duration::from_secs(2) {
            (self.progress)(
                Totals {
                    bytes: self.totals.bytes.saturating_add(partial),
                    ..self.totals
                },
                self.expected,
            );
            self.last_report = Instant::now();
        }
        Ok(())
    }

    // Both passes traverse the same anchored paths and reject the same object types.
    fn visit(&mut self, dir: &File, target: Option<&Path>, depth: usize) -> Result<()> {
        ensure!(depth <= 128, "site directory nesting exceeds 128 levels");
        let start = dir.metadata()?;
        ensure!(
            start.dev() == self.device,
            "site contains a nested filesystem"
        );
        self.totals.directories += 1;
        if let Some(target) = target {
            fs::create_dir(target)?;
        }
        for child in fs::read_dir(anchored(dir))? {
            self.checkpoint(0)?;
            let child = child?;
            // Apply the same name filter to inventory and copy. Never traverse
            // an excluded directory, even if it contains links or other mounts.
            let name = child.file_name();
            if name.to_str().is_some_and(|s| self.excluded.contains(s)) {
                self.totals.skipped += 1;
                continue;
            }
            let path = child.path();
            let destination = target.map(|dir| dir.join(&name));
            let meta = path.symlink_metadata()?;
            ensure!(
                meta.dev() == self.device,
                "nested filesystem at {}",
                child.file_name().to_string_lossy()
            );
            if meta.is_dir() {
                let nested = directory(&path)?;
                ensure!(
                    metadata_unchanged(&meta, &nested.metadata()?)?,
                    "source directory changed"
                );
                self.visit(&nested, destination.as_deref(), depth + 1)?;
            } else {
                ensure!(
                    meta.is_file(),
                    "cannot clone a link or special file: {}",
                    child.file_name().to_string_lossy()
                );
                let bytes = self
                    .totals
                    .bytes
                    .checked_add(meta.len())
                    .context("site size overflow")?;
                self.totals.blocks = self
                    .totals
                    .blocks
                    .checked_add(u128::from(meta.len()).div_ceil(self.unit))
                    .context("block count overflow")?;
                if let Some(destination) = &destination {
                    let expected = self.expected.context("missing file inventory")?;
                    ensure!(
                        self.totals.files < expected.files
                            && bytes <= expected.bytes
                            && self.totals.blocks <= expected.blocks,
                        "site grew during copy"
                    );
                    copy_regular_with_progress(
                        &path,
                        destination,
                        &meta,
                        Some(&mut |n| self.checkpoint(n)),
                    )
                    .with_context(|| format!("copy {}", child.file_name().to_string_lossy()))?;
                }
                self.totals.files += 1;
                self.totals.bytes = bytes;
            }
            if meta.is_dir()
                && let Some(destination) = destination
            {
                crate::ops::reader::directory(destination)?
                    .set_times(FileTimes::new().set_modified(meta.modified()?))?;
            }
        }
        ensure!(
            metadata_unchanged(&start, &dir.metadata()?)?,
            "site directory changed during copy"
        );
        if let Some(target) = target {
            preserve_permissions(target, &start)?;
            crate::ops::reader::directory(target)?.sync_all()?;
        }
        Ok(())
    }
}

pub(crate) struct Tree {
    // Drop staging before closing the descriptor anchoring it.
    stage: Staging,
    base: File,
    root: PathBuf,
    target: PathBuf,
    pub totals: Totals,
}

pub(crate) fn stage(
    root: &Path,
    source: Option<&Path>,
    target: &Path,
    excluded: &BTreeSet<String>,
    task: i64,
    progress: &Report<'_>,
) -> Result<Tree> {
    ensure!(
        root.is_absolute() && root.canonicalize()? == root,
        "invalid sites directory"
    );
    ensure!(target.parent() == Some(root), "invalid clone destination");
    let base = directory(root)?;
    let parent = anchored(&base);
    let target = parent.join(target.file_name().context("missing target name")?);
    ensure_absent(&target)?;
    let stage = Staging::new(&parent)?;
    let payload = stage.path().join("payload");
    let totals = if let Some(source) = source {
        ensure!(
            source != root && source.starts_with(root),
            "source must be inside the sites directory"
        );
        let relative = source.strip_prefix(root)?;
        let src = open_source(&base, relative)?;
        let before = src.metadata()?;
        let capacity = Capacity::read(&base)?;
        let mut copy = Walker {
            excluded,
            unit: capacity.unit,
            expected: None,
            task,
            device: before.dev(),
            totals: Totals::default(),
            last_report: Instant::now(),
            progress,
        };
        copy.visit(&src, None, 0)?;
        let expected = std::mem::take(&mut copy.totals);
        (progress)(expected, None);
        Capacity::read(&base)?.check(expected)?;
        copy.expected = Some(expected);
        copy.checkpoint(0)?;
        copy.last_report = Instant::now();
        copy.visit(&src, Some(&payload), 0)?;
        ensure!(
            copy.totals == expected,
            "site inventory changed during copy"
        );
        ensure!(
            metadata_unchanged(&before, &open_source(&base, relative)?.metadata()?)?,
            "source directory replaced"
        );
        copy.totals
    } else {
        fs::create_dir(&payload)?;
        Totals::default()
    };
    Ok(Tree {
        stage,
        base,
        root: root.into(),
        target,
        totals,
    })
}

impl Tree {
    /// The callback only reserves the disabled site in SQLite. If it fails, move our
    /// own directory back into private staging instead of removing a live path.
    pub(crate) fn publish(self, reserve: impl FnOnce() -> Result<i64>) -> Result<i64> {
        let _writer = super::WRITER
            .lock()
            .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
        let current = directory(&self.root)?.metadata()?;
        let parent = self.base.metadata()?;
        ensure!(
            (current.dev(), current.ino()) == (parent.dev(), parent.ino()),
            "sites directory changed"
        );
        let payload = self.stage.path().join("payload");
        let identity = payload.symlink_metadata()?;
        rename_exclusive(&payload, &self.target)?;
        match reserve() {
            Ok(id) => Ok(id),
            Err(err) => {
                let actual = self.target.symlink_metadata()?;
                ensure!(
                    (actual.dev(), actual.ino()) == (identity.dev(), identity.ino()),
                    "target replaced after failed site reservation"
                );
                rename_exclusive(&self.target, &payload)
                    .context("site save failed; check the new directory")?;
                Err(err)
            }
        }
    }
}
