//! Keep uploads private and pin file-manager selections to the reviewed inode.
//! No client-supplied filename is ever used as a staging path.
use crate::files::resumable::StagedInput;
use crate::{files, ops, state::AppState, tasks};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, Write},
    path::Path,
};

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Input {
    Upload { name: String, bytes: u64 },
    Server { path: String },
}

pub(super) struct Selected {
    pub name: String,
    pub bytes: u64,
    pub revision: String,
    file: Option<(File, fs::Metadata)>,
}

fn staging(dir: &Path, bytes: u64) -> Result<File> {
    spool(dir, bytes).map(|(file, _)| file)
}

pub(super) fn spool(dir: &Path, bytes: u64) -> Result<(File, u64)> {
    ensure!(bytes > 0, "empty SQL file");
    fs::create_dir_all(dir)?;
    ensure!(
        dir.symlink_metadata()?.is_dir(),
        "invalid SQL staging directory"
    );
    let space = ops::archive_space(dir, bytes)?;
    ensure!(space.sufficient, "not enough disk space to stage SQL file");
    let path = dir.join(format!(".import-{}", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).read(true).write(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&path)?;
    // Linux keeps the descriptor alive until the worker exits. A disconnected
    // browser, failed request or panel crash cannot orphan uploaded SQL.
    fs::remove_file(path)?;
    Ok((file, space.payload_limit()))
}

impl Input {
    pub(super) fn select(&self, state: &AppState) -> Result<Selected> {
        let selected = match self {
            Self::Upload { name, bytes } => Selected {
                name: name.clone(),
                bytes: *bytes,
                revision: "upload".into(),
                file: None,
            },
            Self::Server { path } => {
                let (resolved, name, bytes) = files::resolve_download(state, path)?;
                let mut options = OpenOptions::new();
                options.read(true);
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
                }
                let file = options.open(&resolved)?;
                let meta = file.metadata()?;
                ensure!(
                    meta.is_file() && meta.len() == bytes,
                    "file changed, select it again"
                );
                let revision = {
                    use std::os::unix::fs::MetadataExt;
                    format!(
                        "{}:{}:{}:{}:{}",
                        resolved.display(),
                        meta.dev(),
                        meta.ino(),
                        meta.ctime(),
                        meta.ctime_nsec()
                    )
                };
                Selected {
                    name,
                    bytes,
                    revision,
                    file: Some((file, meta)),
                }
            }
        };
        ensure!(
            selected.bytes > 0
                && selected.name.len() <= 255
                && !selected.name.contains(['/', '\\'])
                && !selected.name.chars().any(char::is_control),
            "invalid SQL file name or size"
        );
        Ok(selected)
    }
}

impl Selected {
    pub(super) fn freeze(
        self,
        dir: &Path,
        upload: Option<StagedInput>,
        task: i64,
        whole_file: bool,
        mut publish: impl FnMut(u64, u64),
    ) -> Result<(File, Option<String>)> {
        let check_cancel = || -> Result<()> {
            if tasks::flags(task).1 {
                return Err(tasks::Cancelled.into());
            }
            Ok(())
        };
        let (file, sha256) = if let Some((mut src, before)) = self.file {
            ensure!(upload.is_none(), "unexpected upload");
            let mut output = staging(dir, self.bytes)?;
            let mut digest = whole_file.then(Sha256::new);
            let mut last = std::time::Instant::now();
            let mut block = vec![0u8; 128 * 1024];
            let mut left = self.bytes;
            while left > 0 {
                check_cancel()?;
                let n = left.min(block.len() as u64) as usize;
                src.read_exact(&mut block[..n])
                    .context("source file truncated")?;
                output.write_all(&block[..n])?;
                if let Some(hash) = &mut digest {
                    hash.update(&block[..n]);
                }
                left -= n as u64;
                if last.elapsed().as_secs() > 0 {
                    publish(self.bytes - left, self.bytes);
                    last = std::time::Instant::now();
                }
            }
            ensure!(
                ops::metadata_unchanged(&before, &src.metadata()?)?,
                "source file changed while reading"
            );
            output.rewind()?;
            (output, digest.map(|hash| hex::encode(hash.finalize())))
        } else {
            upload
                .context("missing SQL upload")?
                .verify(whole_file, check_cancel, publish)?
        };
        ensure!(
            file.metadata()?.len() == self.bytes,
            "SQL upload size mismatch"
        );
        Ok((file, sha256))
    }
}
