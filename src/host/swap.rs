use super::{checked_host, reload_mount_units, run_host};
use anyhow::{Result, bail, ensure};
use std::fs;
use std::path::Path as FsPath;

async fn allocate_swap(path: &str, size: u32) -> Result<()> {
    // Some filesystems do not implement fallocate. Write real blocks on those hosts.
    if matches!(
        run_host("fallocate", &["-l", &format!("{size}M"), path]).await,
        Ok((true, _))
    ) {
        return Ok(());
    }
    let path = path.to_string();
    tokio::task::spawn_blocking(move || -> Result<()> {
        use std::io::Write;
        let mut options = fs::OpenOptions::new();
        options.write(true).truncate(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        let mut file = options.open(path)?;
        let block = vec![0u8; 1024 * 1024];
        for _ in 0..size {
            file.write_all(&block)?;
        }
        file.sync_all()?;
        Ok(())
    })
    .await?
}

pub(crate) async fn replace_swap(size: u32) -> Result<()> {
    let path = FsPath::new("/swapfile");
    let fstab = FsPath::new("/etc/fstab");
    let raw = crate::ops::reader::text(fstab)?;
    ensure!(fstab.symlink_metadata()?.is_file(), "invalid fstab");
    let active = crate::ops::reader::text("/proc/swaps")?
        .lines()
        .any(|line| line.split_whitespace().next() == Some("/swapfile"));
    ensure!(!path.is_symlink(), "unexpected swap path");
    let exists = path.try_exists()?;
    if exists {
        ensure!(path.symlink_metadata()?.is_file(), "unexpected swap path");
        let registered = raw.lines().any(|line| {
            let mut words = line.split_whitespace();
            words.next() == Some("/swapfile") && words.nth(1) == Some("swap")
        });
        ensure!(
            active || registered,
            "refusing to replace an unmanaged file"
        );
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let temp = format!("/.armilore-swap-{id}");
    let previous = format!("{temp}.previous");
    let mut staged = false;
    let mut moved = false;
    let mut installed = false;
    let mut stopped = false;
    let updated = update_fstab_swap_entry(&raw, size > 0);
    let mut wrote = false;
    let result = async {
        if size > 0 {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create_new(true);
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            opts.open(&temp)?;
            staged = true;
            allocate_swap(&temp, size).await?;
            checked_host("mkswap", &[&temp]).await?;
        }
        ensure!(
            crate::ops::reader::text(fstab)? == raw,
            "fstab changed during allocation"
        );
        if active {
            checked_host("swapoff", &["/swapfile"]).await?;
            stopped = true;
        }
        if exists {
            fs::rename(path, &previous)?;
            moved = true;
        }
        if size > 0 {
            fs::rename(&temp, path)?;
            staged = false;
            installed = true;
            checked_host("swapon", &["/swapfile"]).await?;
        }
        ensure!(
            crate::ops::reader::text(fstab)? == raw,
            "fstab changed during swap update"
        );
        crate::ops::write_atomic(fstab, updated.as_bytes())?;
        wrote = true;
        reload_mount_units().await
    }
    .await;
    if let Err(e) = result {
        if staged {
            let _ = fs::remove_file(&temp);
        }
        let rollback = async {
            if installed {
                if crate::ops::reader::text("/proc/swaps")?
                    .lines()
                    .any(|line| line.split_whitespace().next() == Some("/swapfile"))
                {
                    checked_host("swapoff", &["/swapfile"]).await?;
                }
                fs::remove_file(path)?;
            }
            if moved {
                fs::rename(&previous, path)?;
            }
            if stopped {
                checked_host("swapon", &["/swapfile"]).await?;
            }
            if wrote {
                ensure!(
                    crate::ops::reader::text(fstab)? == updated,
                    "fstab changed during rollback"
                );
                crate::ops::write_atomic(fstab, raw.as_bytes())?;
                reload_mount_units().await?;
            }
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(rb) = rollback {
            bail!("{e}; swap recovery failed: {rb}, previous path: {previous}");
        }
        return Err(e);
    }
    if moved {
        fs::remove_file(previous)?;
    }
    Ok(())
}

fn update_fstab_swap_entry(raw: &str, enable: bool) -> String {
    let mut lines: Vec<String> = raw
        .lines()
        .filter(|l| {
            let trimmed = l.trim();
            let mut words = trimmed.split_whitespace();
            !(words.next() == Some("/swapfile") && words.nth(1) == Some("swap"))
        })
        .map(str::to_string)
        .collect();
    if enable {
        lines.push("/swapfile none swap sw 0 0".into());
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", lines.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swap_entry_is_idempotent() {
        let fstab = "UUID=abc / ext4 defaults 0 1\n";
        let with_swap = update_fstab_swap_entry(fstab, true);
        assert!(with_swap.contains("/swapfile none swap sw 0 0"));
        let again = update_fstab_swap_entry(&with_swap, true);
        assert_eq!(again.matches("/swapfile").count(), 1);
        let removed = update_fstab_swap_entry(&again, false);
        assert!(!removed.contains("/swapfile"));
    }
}
