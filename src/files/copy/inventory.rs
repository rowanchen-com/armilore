//! A private, sequential inventory keeps memory proportional to directory
//! depth. Replay the same entries for staging, verification and move cleanup.
use super::Monitor;
use crate::{
    files::{self, staging::Folder},
    ops,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::{self, File, Metadata},
    io::{BufReader, BufWriter, Seek, Write},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
enum Record {
    Entry(OsString, String),
    Leave,
}

struct Frame {
    folder: Folder,
    path: PathBuf,
}

impl Frame {
    fn open(path: PathBuf, expected: &Metadata, parents: &[Frame]) -> Result<Self> {
        let folder = Folder::open(&path)?;
        ensure!(
            ops::metadata_unchanged(expected, &folder.meta)?,
            files::RevisionConflict
        );
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(
                !parents
                    .iter()
                    .any(|dir| dir.folder.meta.dev() == expected.dev()
                        && dir.folder.meta.ino() == expected.ino()),
                "recursive mount"
            );
        }
        Ok(Self { folder, path })
    }
}

enum Records {
    Single(Metadata),
    Tree(File),
}

pub(super) struct Inventory {
    records: Records,
    pub entries: u64,
    pub bytes: u64,
}

#[derive(Clone, Copy)]
pub(super) enum Step {
    Enter,
    File,
    Leave,
}

impl Inventory {
    pub(super) fn scan(source: &Path, stage: &Path, monitor: &mut Monitor<'_>) -> Result<Self> {
        let root = source.symlink_metadata()?;
        let available = ops::archive_space(stage, 0)?.payload_limit();
        if root.is_file() {
            let bytes = root.len();
            ensure!(
                bytes <= available,
                std::io::Error::from(std::io::ErrorKind::StorageFull)
            );
            return Ok(Self {
                records: Records::Single(root),
                entries: 1,
                bytes,
            });
        }
        let list = stage.join("inventory");
        let file = File::options()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&list)?;
        fs::remove_file(&list)?;
        let mut out = BufWriter::new(file);
        let mut entries = 0u64;
        let mut bytes = 0u64;
        let mut parents = Vec::<Frame>::new();
        let mut readers = Vec::<fs::ReadDir>::new();
        let mut path = source.to_owned();
        let mut relative = PathBuf::new();
        use std::os::unix::fs::MetadataExt;
        let device = root.dev();
        loop {
            monitor.scanning(&relative, entries)?;
            let meta = path.symlink_metadata()?;
            ensure!(meta.dev() == device, "cannot copy across a nested mount");
            ensure!(
                !files::internal_entry(&path) && (meta.is_dir() || meta.is_file()),
                std::io::Error::new(
                    std::io::ErrorKind::Unsupported,
                    format!(
                        "cannot copy temporary entries, links or special files: {}",
                        path.display()
                    )
                )
            );
            let name = path.file_name().context("missing source name")?.to_owned();
            serde_json::to_writer(&mut out, &Record::Entry(name, ops::file_revision(&meta)?))?;
            out.write_all(b"\n")?;
            entries += 1;
            if meta.is_dir() {
                let frame = Frame::open(path, &meta, &parents)?;
                readers.push(fs::read_dir(&frame.folder.path)?);
                parents.push(frame);
            } else {
                relative.pop();
                bytes = bytes
                    .checked_add(meta.len())
                    .context("copy size overflow")?;
                ensure!(
                    bytes <= available,
                    std::io::Error::new(
                        std::io::ErrorKind::StorageFull,
                        "insufficient destination space for copy"
                    )
                );
            }
            loop {
                let Some(reader) = readers.last_mut() else {
                    out.flush()?;
                    return Ok(Self {
                        records: Records::Tree(out.into_inner()?),
                        entries,
                        bytes,
                    });
                };
                if let Some(item) = reader.next() {
                    path = item?.path();
                    relative.push(path.file_name().context("missing source name")?);
                    break;
                }
                readers.pop();
                relative.pop();
                let frame = parents.pop().context("missing copy parent")?;
                ensure!(
                    ops::metadata_unchanged(&frame.folder.meta, &frame.path.symlink_metadata()?)?,
                    files::RevisionConflict
                );
                serde_json::to_writer(&mut out, &Record::Leave)?;
                out.write_all(b"\n")?;
            }
        }
    }

    pub(super) fn replay(
        &mut self,
        source: &Path,
        removing: bool,
        mut visit: impl FnMut(Step, &Path, &Path, &Metadata) -> Result<()>,
    ) -> Result<()> {
        let file = match &mut self.records {
            Records::Single(meta) => {
                ensure!(
                    ops::metadata_unchanged(meta, &source.symlink_metadata()?)?,
                    files::RevisionConflict
                );
                return visit(Step::File, source, Path::new(""), meta);
            }
            Records::Tree(file) => file,
        };
        file.rewind()?;
        let input = serde_json::Deserializer::from_reader(BufReader::new(file));
        let mut parents = Vec::<Frame>::new();
        let mut relative = PathBuf::new();
        let mut seen = 0;
        for record in input.into_iter::<Record>() {
            match record? {
                Record::Entry(name, revision) => {
                    let path = if let Some(dir) = parents.last() {
                        ensure!(
                            Path::new(&name).file_name() == Some(name.as_os_str()),
                            "invalid copy entry"
                        );
                        relative.push(&name);
                        dir.folder.path.join(name)
                    } else {
                        ensure!(
                            seen == 0 && source.file_name() == Some(name.as_os_str()),
                            "invalid copy root"
                        );
                        source.to_owned()
                    };
                    let meta = path.symlink_metadata()?;
                    ensure!(
                        ops::file_revision(&meta)? == revision,
                        files::RevisionConflict
                    );
                    seen += 1;
                    if meta.is_dir() {
                        let frame = Frame::open(path, &meta, &parents)?;
                        visit(Step::Enter, &frame.path, &relative, &meta)?;
                        parents.push(frame);
                    } else {
                        ensure!(meta.is_file(), files::RevisionConflict);
                        visit(Step::File, &path, &relative, &meta)?;
                        relative.pop();
                    }
                }
                Record::Leave => {
                    let frame = parents.pop().context("invalid copy inventory")?;
                    let meta = frame.path.symlink_metadata()?;
                    // Removing the recorded children changes directory timestamps.
                    ensure!(
                        meta.is_dir()
                            && if removing {
                                files::identity(&meta) == files::identity(&frame.folder.meta)
                            } else {
                                ops::metadata_unchanged(&frame.folder.meta, &meta)?
                            },
                        files::RevisionConflict
                    );
                    visit(Step::Leave, &frame.path, &relative, &meta)?;
                    relative.pop();
                }
            }
        }
        ensure!(
            parents.is_empty() && seen == self.entries,
            "incomplete copy inventory"
        );
        Ok(())
    }
}
