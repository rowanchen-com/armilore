//! Bounded observations for inventory, disk usage and lifecycle checks.
use anyhow::{Context, Result, ensure};
use std::time::Duration;
use tokio::{io::AsyncReadExt, process::Command};

pub(crate) async fn bounded_output(cmd: &mut Command, limit: u64) -> Result<String> {
    let (buf, truncated) = capture_output(cmd, limit, 8192).await?;
    ensure!(!truncated, "probe output too large");
    Ok(String::from_utf8(buf)?.trim().to_owned())
}

/// Read-only commands only. Drop the child as soon as the preview is full.
pub(crate) async fn capture_output(
    cmd: &mut Command,
    seconds: u64,
    max_bytes: usize,
) -> Result<(Vec<u8>, bool)> {
    use std::process::Stdio;
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut pipe = child
        .stdout
        .take()
        .context("missing probe output")?
        .take(max_bytes as u64 + 1);
    let mut buf = Vec::new();
    tokio::time::timeout(Duration::from_secs(seconds), async {
        pipe.read_to_end(&mut buf).await?;
        if buf.len() > max_bytes {
            buf.truncate(max_bytes);
            return Ok((buf, true));
        }
        ensure!(child.wait().await?.success(), "probe command failed");
        Ok::<_, anyhow::Error>((buf, false))
    })
    .await
    .context("probe timeout")?
}
