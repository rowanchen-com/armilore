//! Shared execution and mount operations for the local host.

pub(crate) mod accounts;
pub(crate) mod daemons;
pub(crate) mod distro;
pub(crate) mod mounts;
pub(crate) mod ports;
pub(crate) mod projects;
pub(crate) mod storage;
pub(crate) mod swap;
pub(crate) mod systemd;
pub(crate) mod timezone;
pub(crate) mod tuning;
pub(crate) mod utilities;

pub(crate) fn read_config(path: &FsPath) -> Result<String> {
    use anyhow::Context;
    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let parent = path.parent().context("missing configuration directory")?;
    let dir = crate::sites::defaults::open_root(FsPath::new("/"), parent)?;
    let path = FsPath::new(&format!("/proc/self/fd/{}", dir.as_raw_fd()))
        .join(path.file_name().context("missing configuration file")?);
    let file = match std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        other => other?,
    };
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.nlink() == 1 && meta.len() <= 524288,
        "invalid configuration file"
    );
    let mut text = String::new();
    file.take(524289).read_to_string(&mut text)?;
    ensure!(text.len() as u64 == meta.len(), "configuration changed");
    Ok(text)
}

use anyhow::{Result, ensure};
use std::path::Path as FsPath;
use std::time::Duration;
use tokio::process::Command;

pub(crate) async fn run_host(bin: &str, args: &[&str]) -> Result<(bool, String)> {
    run_host_timeout(bin, args, 12).await
}

pub(crate) async fn run_host_timeout(
    bin: &str,
    args: &[&str],
    secs: u64,
) -> Result<(bool, String)> {
    let out = tokio::time::timeout(
        Duration::from_secs(secs),
        Command::new(bin)
            .args(args)
            .env_clear()
            .env(
                "PATH",
                "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            )
            .env("HOME", "/root")
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| anyhow::anyhow!("{bin} timed out after {secs}s"))?
    .map_err(|e| anyhow::anyhow!("{bin}: {e}"))?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
    .trim()
    .to_string();
    Ok((out.status.success(), text))
}

pub(crate) async fn checked_host(bin: &str, args: &[&str]) -> Result<()> {
    let (ok, out) = run_host(bin, args).await?;
    ensure!(ok, "{bin} failed: {out}");
    Ok(())
}

async fn reload_mount_units() -> Result<()> {
    if FsPath::new("/run/systemd/system").is_dir() {
        checked_host("systemctl", &["daemon-reload"]).await?;
    }
    Ok(())
}

pub(crate) async fn set_sysctl(key: &str, val: &str) -> Result<()> {
    let (ok, out) = run_host_timeout("sysctl", &["-w", &format!("{key}={val}")], 8).await?;
    ensure!(ok, "sysctl {key} failed: {out}");
    ensure!(
        crate::ops::reader::text(format!("/proc/sys/{}", key.replace('.', "/")))?.trim() == val,
        "sysctl did not apply {key}"
    );
    Ok(())
}
