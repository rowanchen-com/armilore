//! Extract into a private directory on the selected filesystem. Only final
//! publication holds the panel writer lock. No partial output is exposed.
use super::{MAX_ARCHIVE_ENTRIES, inspect::Format, job::Monitor, reader};
use crate::{
    files::{
        self, EditRequest, RevisionConflict,
        staging::{Staging, ensure_absent},
    },
    ops::{self, rename_exclusive},
    state::AppState,
};
use anyhow::{Context, Result, bail, ensure};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

pub(in crate::files) struct Plan {
    pub(super) source: PathBuf,
    original: fs::Metadata,
    directory: PathBuf,
    parent_id: String,
    folder: Option<String>,
}

impl Plan {
    pub(in crate::files) fn run_edit(state: &AppState, req: &EditRequest) -> Result<()> {
        let (dir, folder) = if req.action == "extract_into" {
            let dest = files::resolve_mutation(state, &req.target, true)?;
            let name = dest
                .file_name()
                .and_then(|s| s.to_str())
                .context("invalid folder name")?;
            (
                files::clean_path_str(dest.parent().context("missing extraction parent")?),
                Some(name.to_owned()),
            )
        } else if req.target.trim().is_empty() {
            let path = files::resolve_mutation(state, &req.path, false)?;
            (
                files::clean_path_str(path.parent().context("missing archive parent")?),
                None,
            )
        } else {
            (req.target.clone(), None)
        };
        let plan = Self::prepare(state, &req.path, &req.revision, &dir, folder)?;
        let _lock = plan.reserve()?;
        plan.run(state, &mut Monitor::default()).map(|_| ())
    }

    pub(super) fn prepare(
        state: &AppState,
        path: &str,
        revision: &str,
        dir: &str,
        folder: Option<String>,
    ) -> Result<Self> {
        let source = files::resolve_mutation(state, path, false)?;
        let original = source.symlink_metadata()?;
        ensure!(original.is_file(), "expected an archive");
        ensure!(
            revision.is_empty() || ops::file_revision(&original)? == revision,
            RevisionConflict
        );
        let directory = files::resolve(state, dir, false)?;
        let meta = directory.symlink_metadata()?;
        ensure!(meta.is_dir(), "destination is not a directory");
        if let Some(name) = &folder {
            files::validate_filename(name)?;
            let path = directory.join(name);
            files::resolve_mutation(state, &files::clean_path_str(&path), true)?;
            ensure_absent(&path).map_err(|err| {
                if err
                    .downcast_ref::<io::Error>()
                    .is_some_and(|e| e.kind() == io::ErrorKind::AlreadyExists)
                {
                    RevisionConflict.into()
                } else {
                    err
                }
            })?;
        }
        Ok(Self {
            source,
            original,
            directory,
            parent_id: files::identity(&meta),
            folder,
        })
    }

    pub(super) fn destination(&self) -> String {
        match &self.folder {
            Some(name) => files::clean_path_str(&self.directory.join(name)),
            None => files::clean_path_str(&self.directory),
        }
    }

    pub(super) fn reserve(&self) -> Result<tokio::sync::OwnedMutexGuard<()>> {
        ops::try_lock_resource(&format!(
            "{}{}",
            files::transfer::OUTPUT_LOCK,
            self.destination()
        ))
        .ok_or_else(|| RevisionConflict.into())
    }

    fn check(&self) -> Result<()> {
        ensure!(
            self.source
                .symlink_metadata()
                .is_ok_and(|m| ops::metadata_unchanged(&self.original, &m).unwrap_or(false)),
            RevisionConflict
        );
        ensure!(
            self.directory
                .symlink_metadata()
                .is_ok_and(|m| m.is_dir() && files::identity(&m) == self.parent_id),
            RevisionConflict
        );
        Ok(())
    }

    pub(super) fn run(self, state: &AppState, monitor: &mut Monitor) -> Result<(usize, u64)> {
        monitor.phase(state, "scan")?;
        self.check()?;
        let format = Format::verify(&self.source, &self.original, &|| monitor.check())?;
        self.check()?;
        let parent = files::staging::directory(&self.directory)?;
        let dest = {
            ensure!(
                files::identity(&parent.metadata()?) == self.parent_id,
                RevisionConflict
            );
            files::staging::anchored(&parent)
        };

        let mut stage = Staging::new(&dest)?;
        let incoming = stage.path().join("incoming");
        fs::create_dir(&incoming)?;
        ensure!(
            ops::archive_space(&dest, 0)?.sufficient,
            io::Error::new(io::ErrorKind::StorageFull, "insufficient extraction space")
        );
        monitor.phase(state, "running")?;
        match format {
            Format::Bundle(tool) => {
                reader::run(
                    tool,
                    "-xf",
                    &self.source,
                    &self.original,
                    Some(&incoming),
                    &|| {
                        monitor.check()?;
                        self.check()?;
                        stage.check()
                    },
                )?;
            }
            Format::Gzip(name) => gzip(
                reader::open_checked(&self.source, &self.original)?,
                &incoming.join(name),
                monitor,
            )?,
        }
        monitor.phase(state, "checking")?;
        self.check()?;
        stage.check()?;
        let (roots, count, bytes) = inspect_output(&incoming, monitor)?;
        let folder = self.folder.as_ref().map(|s| dest.join(s));
        if let Some(folder) = &folder {
            ensure_absent(folder)?;
        } else {
            let reserved = ops::busy_resources(files::transfer::OUTPUT_LOCK);
            for from in &roots {
                monitor.check()?;
                let name = from.file_name().context("invalid output name")?;
                ensure!(
                    !reserved.contains(&files::clean_path_str(&self.directory.join(name))),
                    io::Error::new(io::ErrorKind::AlreadyExists, "destination reserved")
                );
                ensure_absent(&dest.join(name))?;
            }
        }
        // Large archives can contain thousands of top-level entries. Do the
        // name checks above without blocking unrelated edits. Exclusive renames
        // still reject a destination created between the check and publication.
        let _writer = files::WRITER
            .lock()
            .map_err(|_| anyhow::anyhow!("file writer unavailable"))?;
        self.check()?;
        stage.check()?;
        monitor.commit()?;
        if let Some(folder) = folder {
            rename_exclusive(&incoming, &folder)?;
        } else {
            publish(&mut stage, &dest, &roots, &self.directory)?;
        }
        Ok((count, bytes))
    }
}

fn gzip(source: fs::File, dst: &Path, monitor: &Monitor) -> Result<()> {
    let size = source.metadata()?.len();
    let mut reader = flate2::read::MultiGzDecoder::new(source.take(size));
    let mut output = files::create_private(dst)?;
    let mut buf = vec![0u8; 128 * 1024];
    let mut remaining = 0;
    loop {
        monitor.check()?;
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        if remaining < n as u64 {
            remaining = ops::archive_space(dst, 0)?
                .payload_limit()
                .min(16 * 1024 * 1024);
        }
        remaining = remaining.checked_sub(n as u64).ok_or_else(|| {
            io::Error::new(io::ErrorKind::StorageFull, "insufficient extraction space")
        })?;
        output.write_all(&buf[..n])?;
    }
    output.sync_all()?;
    Ok(())
}

fn inspect_output(root: &Path, monitor: &Monitor) -> Result<(Vec<PathBuf>, usize, u64)> {
    ensure!(
        root.symlink_metadata()?.is_dir(),
        "invalid extraction directory"
    );
    let mut pending = vec![root.to_owned()];
    let mut roots = Vec::new();
    let mut count = 0;
    let mut bytes = 0u64;
    while let Some(path) = pending.pop() {
        for child in fs::read_dir(&path)? {
            monitor.check()?;
            let child = child?;
            count += 1;
            ensure!(count <= MAX_ARCHIVE_ENTRIES, "too many extracted entries");
            let target = child.path();
            files::validate_filename(
                child
                    .file_name()
                    .to_str()
                    .context("invalid extracted name")?,
            )?;
            let meta = target.symlink_metadata()?;
            ensure!(
                meta.is_dir() || meta.is_file(),
                "unsupported extracted file"
            );
            {
                use std::os::unix::fs::{MetadataExt, PermissionsExt};
                ensure!(
                    !meta.is_file() || meta.nlink() == 1,
                    "archive contains hard links"
                );
                if meta.mode() & 0o7000 != 0 {
                    fs::set_permissions(&target, fs::Permissions::from_mode(meta.mode() & 0o777))?;
                }
            }
            if path == root {
                roots.push(target.clone());
            }
            if meta.is_dir() {
                pending.push(target);
            } else {
                bytes = bytes.saturating_add(meta.len());
            }
        }
    }
    ensure!(!roots.is_empty(), "empty archive");
    Ok((roots, count, bytes))
}

fn publish(stage: &mut Staging, dest: &Path, roots: &[PathBuf], display: &Path) -> Result<()> {
    let mut moved: Vec<(&Path, PathBuf)> = Vec::new();
    for from in roots {
        let to = dest.join(from.file_name().context("invalid output name")?);
        if let Err(error) = rename_exclusive(from, &to) {
            let mut failures = Vec::new();
            for (src, dst) in moved.into_iter().rev() {
                if let Err(e) = rename_exclusive(&dst, src) {
                    failures.push(e.to_string());
                }
            }
            if !failures.is_empty() {
                stage.preserve();
                let saved = display
                    .join(
                        stage
                            .path()
                            .file_name()
                            .context("missing staging directory")?,
                    )
                    .join("incoming");
                bail!(
                    "extract failed: {error}; could not undo {}. Staging directory: {}",
                    failures.join(", "),
                    saved.display()
                );
            }
            return Err(error.into());
        }
        moved.push((from.as_path(), to));
    }
    Ok(())
}
