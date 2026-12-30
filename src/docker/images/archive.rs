//! Docker is the only archive reader. No extraction into the panel's filesystem.
use crate::config::Layout;
use crate::docker::storage::{reserve, stream};
use crate::{ops, tasks};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

fn temporary(dir: &Path) -> Result<(Temporary, File)> {
    let path = dir.join(format!(".image-{}.part", uuid::Uuid::new_v4()));
    let mut opts = OpenOptions::new();
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.create_new(true).read(true).write(true).open(&path)?;
    Ok((Temporary(path), file))
}

// Server imports use an unlinked snapshot so edits to the source cannot
// change the stream handed to Docker. Exports always include a digest.
async fn prepare_archive(
    file: File,
    before: &fs::Metadata,
    copy: Option<File>,
    whole_file: bool,
    publish: &(dyn Fn(String) + Sync),
) -> Result<(File, Option<String>)> {
    let total = before.len();
    ensure!(
        before.is_file() && total > 0,
        "expected a nonempty image archive"
    );
    let task = tasks::DOCKER_TASK.try_with(|id| *id).ok();
    let mut control = task.map(tasks::Control::register).transpose()?;
    let mut input = tokio::fs::File::from_std(file);
    let mut snapshot = copy.map(tokio::fs::File::from_std);
    input.rewind().await?;
    let mut block = vec![0u8; 256 * 1024];
    let mut hash = whole_file.then(Sha256::new);
    let stage = if whole_file { "verify" } else { "staging" };
    let mut done = 0u64;
    let mut last = std::time::Instant::now();
    publish(format!("[{stage}] 0 / {total} B"));
    while done < total {
        if task.is_some_and(|id| tasks::flags(id).1) {
            return Err(tasks::Cancelled.into());
        }
        let count = (total - done).min(block.len() as u64) as usize;
        input
            .read_exact(&mut block[..count])
            .await
            .context("archive was truncated")?;
        if let Some(hash) = &mut hash {
            hash.update(&block[..count]);
        }
        if let Some(output) = snapshot.as_mut() {
            output.write_all(&block[..count]).await?;
        }
        done += count as u64;
        if last.elapsed().as_secs() > 0 {
            publish(format!("[{stage}] {done} / {total} B"));
            last = std::time::Instant::now();
        }
    }
    ensure!(
        ops::metadata_unchanged(before, &input.metadata().await?)?,
        "archive changed during verification"
    );
    let mut output = snapshot.unwrap_or(input);
    output.flush().await?;
    output.rewind().await?;
    if control.as_mut().and_then(tasks::Control::close).is_some() {
        return Err(tasks::Cancelled.into());
    }
    Ok((
        output.into_std().await,
        hash.map(|h| hex::encode(h.finalize())),
    ))
}

pub(super) async fn load_path(
    layout: &Layout,
    path: &Path,
    expected: &str,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    let mut opts = OpenOptions::new();
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let src = opts.read(true).open(path)?;
    let meta = src.metadata()?;
    ensure!(
        meta.is_file() && meta.len() > 0,
        "select a nonempty archive file"
    );
    let dir = layout.tmp_dir().canonicalize()?;
    reserve(&dir, meta.len())?;
    let (mut tmp, dest) = temporary(&dir)?;
    fs::remove_file(&tmp.0)?;
    tmp.0.clear();
    let (file, sha256) =
        prepare_archive(src, &meta, Some(dest), !expected.is_empty(), publish).await?;
    load_verified(file, sha256, expected, publish).await
}

pub(crate) async fn load_verified(
    file: File,
    sha256: Option<String>,
    expected: &str,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    if !expected.is_empty() {
        let actual = sha256.as_deref().context("missing image archive digest")?;
        ensure!(
            expected.eq_ignore_ascii_case(actual),
            "[docker checksum] {expected} {actual}"
        );
    }
    let bytes = file.metadata()?.len();
    publish(format!("0 / {bytes} B"));
    let output = stream(&file, &["image", "load"], false, publish).await?;
    let report = serde_json::json!({
        "bytes":bytes,
        "sha256":sha256,
        "verified":!expected.is_empty(),
        "output":output.out.trim(),
        "warnings":output.err.trim(),
        "truncated":output.truncated,
    });
    Ok(format!("[docker import] {report}"))
}

#[derive(serde::Serialize)]
pub(super) struct Export {
    pub path: String,
    pub revision: String,
    pub bytes: u64,
    pub sha256: String,
}

pub(super) fn destination(layout: &Layout, dir: &str, name: &str, remote: bool) -> Result<PathBuf> {
    let dir = if dir.is_empty() {
        crate::docker::storage::backups(layout, &[], true)?
    } else {
        ensure!(!remote, "remote exports use the managed backup directory");
        PathBuf::from(dir)
    };
    ensure!(
        dir.is_dir() && !dir.is_symlink(),
        "select a real output directory"
    );
    let dir = dir.canonicalize()?;
    let path = dir.join(name);
    ensure!(
        !path.try_exists()?,
        "an archive with this name already exists"
    );
    Ok(path)
}

pub(super) async fn save(
    path: &Path,
    image: &str,
    expected: Option<&str>,
    publish: &(dyn Fn(String) + Sync),
) -> Result<Export> {
    let dir = path.parent().context("missing archive directory")?;
    ensure!(dir.canonicalize()? == dir, "archive directory changed");
    if let Some(id) = expected {
        verify_image(image, id).await?;
    }
    let size = super::run(
        &["image", "inspect", "--format", "{{.Size}}", image],
        15,
        1024,
    )
    .await?
    .parse::<u64>()?;
    reserve(dir, size)?;
    let (mut tmp, file) = temporary(dir)?;
    stream(&file, &["image", "save", image], true, publish).await?;
    if let Some(id) = expected {
        verify_image(image, id).await?;
    }
    let file = tokio::fs::File::from_std(file);
    file.sync_all().await?;
    let before = file.metadata().await?;
    let (file, sha256) =
        prepare_archive(file.into_std().await, &before, None, true, publish).await?;
    ensure!(
        dir.canonicalize()? == dir && ops::metadata_unchanged(&before, &tmp.0.symlink_metadata()?)?,
        "archive destination changed"
    );
    ops::rename_exclusive(&tmp.0, path)?;
    tmp.0.clear();
    let after = file.metadata()?;
    ensure!(
        before.len() == after.len()
            && before.modified()? == after.modified()?
            && ops::metadata_unchanged(&after, &path.symlink_metadata()?)?,
        "published archive changed"
    );
    Ok(Export {
        path: path.display().to_string(),
        revision: ops::file_revision(&after)?,
        bytes: after.len(),
        sha256: sha256.context("missing image export digest")?,
    })
}

async fn verify_image(image: &str, id: &str) -> Result<()> {
    ensure!(
        super::run(
            &["image", "inspect", "--format", "{{.Id}}", image],
            15,
            1024
        )
        .await?
            == id,
        "image tag changed during export"
    );
    Ok(())
}
