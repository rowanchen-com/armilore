//! Background archive creation. Never publish a partial or inconsistent archive.
use super::output::{CHECK_INTERVAL, Failure, Job, Progress, Source, capacity};
use crate::{files, ops, state::AppState, tasks};
use anyhow::{Result, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufWriter},
    process::{Child, Command},
};

#[derive(Deserialize)]
pub(crate) struct Request {
    dir: String,
    filename: String,
    format: String,
    entries: Vec<String>,
}

#[derive(Clone)]
pub(super) struct Plan {
    dir: PathBuf,
    names: Vec<PathBuf>,
    revisions: Vec<String>,
    format: files::archive::formats::Format,
}

impl Request {
    pub(crate) fn prepare(self, state: &AppState) -> Result<Job> {
        ensure!(
            (1..=200).contains(&self.entries.len()),
            "select 1 to 200 entries"
        );
        let format = files::archive::formats::lookup(&self.format)?;
        ensure!(
            self.filename
                .to_ascii_lowercase()
                .ends_with(&format!(".{}", format.suffix)),
            "invalid archive extension"
        );
        files::validate_filename(&self.filename)?;
        let dir = files::resolve(state, &self.dir, false)?;
        ensure!(dir.is_dir(), "expected directory");
        let mut seen = HashSet::new();
        let mut names = Vec::new();
        let mut revisions = Vec::new();
        for name in &self.entries {
            files::validate_filename(name)?;
            ensure!(
                seen.insert(name) && name != &self.filename,
                "duplicate archive entry or output"
            );
            let path = dir.join(name);
            let src = files::resolve_mutation(state, &files::clean_path_str(&path), false)?;
            ensure!(src == path, files::RevisionConflict);
            let meta = src.symlink_metadata()?;
            ensure!(
                meta.is_file() || meta.is_dir(),
                "expected a regular file or directory"
            );
            if format.suffix == "gz" {
                ensure!(
                    self.entries.len() == 1 && meta.is_file(),
                    "gzip requires a single file"
                );
            }
            names.push(PathBuf::from(name));
            revisions.push(ops::file_revision(&meta)?);
        }
        let plan = Plan {
            dir,
            names,
            revisions,
            format,
        };
        Job::new(
            state,
            self.dir,
            self.filename,
            Source::Archive(plan),
            String::new(),
        )
    }
}

impl Plan {
    // Compare metadata before and after packing instead of taking the file manager's
    // global write lock for the duration of the subprocess.
    fn scan(&self, cancelled: impl Fn() -> bool) -> Result<Vec<u8>, Failure> {
        let mut hash = Sha256::new();
        for (name, expected) in self.names.iter().zip(&self.revisions) {
            let root = self.dir.join(name);
            let mut pending = vec![root.clone()];
            while let Some(path) = pending.pop() {
                if cancelled() {
                    return Err(Failure::Cancelled);
                }
                let meta = path.symlink_metadata().map_err(|_| Failure::Changed)?;
                if (!meta.is_file() && !meta.is_dir())
                    || path.file_name().is_none_or(|s| {
                        let name = s.to_string_lossy();
                        name.starts_with(".armilore-upload-")
                            || name.starts_with(".armilore-stage-")
                    })
                {
                    return Err(Failure::Unsupported);
                }
                let revision = ops::file_revision(&meta).map_err(|_| Failure::Changed)?;
                if path == root && &revision != expected {
                    return Err(Failure::Changed);
                }
                hash.update(path.as_os_str().as_encoded_bytes());
                hash.update([0]);
                hash.update(revision.as_bytes());
                if meta.is_dir() {
                    let start = pending.len();
                    for item in fs::read_dir(path)? {
                        if cancelled() {
                            return Err(Failure::Cancelled);
                        }
                        pending.push(item?.path());
                    }
                    pending[start..].sort_unstable();
                }
            }
        }
        Ok(hash.finalize().to_vec())
    }

    async fn fingerprint(&self, control: &mut tasks::Control) -> Result<Vec<u8>, Failure> {
        let plan = self.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        tokio::task::spawn_blocking(move || {
            let result = plan.scan(|| tx.is_closed());
            let _ = tx.send(result);
        });
        tokio::select! {
            biased;
            _ = control.requested() => Err(Failure::Cancelled),
            result = rx => result.map_err(|_|Failure::Disk)?,
        }
    }

    fn spawn(&self) -> io::Result<Child> {
        let mut command = Command::from(self.format.command(&self.dir, &self.names));
        command.process_group(0);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
    }

    pub(super) async fn run(
        self,
        dir: &Path,
        file: fs::File,
        progress: &mut Progress,
        control: &mut tasks::Control,
    ) -> Result<fs::Metadata, Failure> {
        progress.update("[fetch scanning]\n").await;
        let before = self.fingerprint(control).await?;
        let mut child = self.spawn().map_err(|err| {
            if err.kind() == io::ErrorKind::NotFound {
                Failure::Tool
            } else {
                Failure::Pack
            }
        })?;
        let output = child.stdout.take().ok_or(Failure::Pack)?;
        progress.update("[fetch packing]\n").await;
        let result = tokio::select! {
            biased;
            _ = control.requested() => Err(Failure::Cancelled),
            result = write_archive(output, dir, file, progress) => result,
        };
        let packed = match result {
            Ok(packed) => packed,
            Err(err) => {
                let _ = tasks::stop_owned(&mut child).await;
                return Err(err);
            }
        };
        let status = tokio::select! {
            biased;
            _ = control.requested() => {
                let _ = tasks::stop_owned(&mut child).await;
                return Err(Failure::Cancelled);
            },
            status = child.wait() => status?,
        };
        if !status.success() || progress.written == 0 {
            return Err(Failure::Pack);
        }
        progress.update("[fetch checking]\n").await;
        if before != self.fingerprint(control).await? {
            return Err(Failure::Changed);
        }
        Ok(packed)
    }
}

async fn write_archive(
    mut reader: tokio::process::ChildStdout,
    dir: &Path,
    file: fs::File,
    progress: &mut Progress,
) -> Result<fs::Metadata, Failure> {
    let mut writer = BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file));
    let mut buf = vec![0u8; 128 * 1024];
    let mut left = 0;
    let mut until_check = 0;
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        if until_check < n as u64 {
            left = capacity(dir).await?;
            until_check = CHECK_INTERVAL;
        }
        left = left.checked_sub(n as u64).ok_or(Failure::Space)?;
        until_check -= n as u64;
        writer.write_all(&buf[..n]).await?;
        progress.written += n as u64;
        progress.update("").await;
    }
    writer.flush().await?;
    writer.get_ref().sync_all().await?;
    Ok(writer.get_ref().metadata().await?)
}
