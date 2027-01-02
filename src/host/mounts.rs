mod live;

use super::{reload_mount_units, run_host_timeout};
use anyhow::Context;
use anyhow::{Result, bail, ensure};
pub(crate) use live::{LiveMounts, MountState};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path as FsPath, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FstabRecord {
    pub device: String,
    pub mount_point: String,
    pub fs_type: String,
    pub options: String,
    pub dump: String,
    pub pass: String,
}

pub(crate) fn is_protected_mount(mount_point: &str) -> bool {
    let path = FsPath::new(mount_point.trim());
    path == FsPath::new("/")
        || ["/boot", "/usr", "/etc", "/proc", "/sys", "/dev"]
            .iter()
            .any(|root| path.starts_with(root))
        || path == FsPath::new("/var")
}

pub(crate) fn validate_fstab_token(raw: &str, label: &str) -> Result<String> {
    let val = raw.trim();
    ensure!(
        !val.is_empty()
            && !val.starts_with('-')
            && val.len() <= 256
            && !val
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || c == '#'),
        "invalid fstab {label}"
    );
    Ok(val.to_string())
}

pub(crate) fn normalize_mount_point(fs_type: &str, raw: &str) -> Result<String> {
    if fs_type == "swap" {
        return Ok("none".into());
    }
    let val = validate_fstab_token(raw, "mount_point")?;
    ensure!(val.starts_with('/'), "mount_point must be an absolute path");
    ensure!(
        !val.contains('\\') && !val.split('/').any(|p| matches!(p, "." | "..")),
        "invalid mount point"
    );
    let cleaned = FsPath::new(&val).components().collect::<PathBuf>();
    ensure!(
        !cleaned.ancestors().any(|p| p.is_symlink()),
        "mount point contains a symbolic link"
    );
    Ok(cleaned.display().to_string())
}

pub(crate) fn parse_fstab_entries(raw: &str) -> Vec<FstabRecord> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = trimmed
            .split_whitespace()
            .take_while(|s| !s.starts_with('#'))
            .collect();
        if cols.len() < 4 {
            continue;
        }
        out.push(FstabRecord {
            device: cols[0].to_string(),
            mount_point: cols[1].to_string(),
            fs_type: cols[2].to_string(),
            options: cols[3].to_string(),
            dump: cols.get(4).copied().unwrap_or("0").to_string(),
            pass: cols.get(5).copied().unwrap_or("0").to_string(),
        });
    }
    out
}

fn format_fstab_line(rec: &FstabRecord) -> String {
    format!(
        "{}\t{}\t{}\t{}\t{}\t{}",
        rec.device, rec.mount_point, rec.fs_type, rec.options, rec.dump, rec.pass
    )
}

pub(crate) fn edit_fstab_content(
    raw: &str,
    match_key: Option<(&str, &str)>,
    replacement: Option<&FstabRecord>,
) -> String {
    let mut out = Vec::new();
    let mut replaced = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            let cols: Vec<&str> = trimmed.split_whitespace().collect();
            if cols.len() >= 4
                && let Some((old_dev, old_mp)) = match_key
                && cols[0] == old_dev
                && cols[1] == old_mp
                && !replaced
            {
                replaced = true;
                if let Some(rec) = replacement {
                    let mut row = format_fstab_line(rec);
                    if let Some((_, comment)) = trimmed.split_once('#') {
                        row.push_str("\t#");
                        row.push_str(comment);
                    }
                    out.push(row);
                }
                continue;
            }
        }
        out.push(line.to_string());
    }
    if !replaced && let Some(rec) = replacement {
        out.push(format_fstab_line(rec));
    }
    if out.is_empty() {
        String::new()
    } else {
        format!("{}\n", out.join("\n"))
    }
}

pub(crate) fn mount_identity(entry: &FstabRecord) -> Result<String> {
    if entry.fs_type != "swap" {
        return normalize_mount_point(&entry.fs_type, &entry.mount_point);
    }
    let raw = validate_fstab_token(&entry.device, "swap device")?;
    let path = live::disk_path(&raw).context("invalid swap path or disk identifier")?;
    Ok(path.display().to_string())
}

fn active_entry(entry: &FstabRecord) -> Result<bool> {
    let key = mount_identity(entry)?;
    match LiveMounts::read()?.state(entry) {
        MountState::Inactive => Ok(false),
        MountState::Active => Ok(true),
        MountState::Conflict => bail!("mount source differs from fstab at {key}"),
    }
}

pub(crate) async fn set_active(entry: &FstabRecord, active: bool) -> Result<()> {
    if !active {
        return deactivate_entry(entry).await;
    }
    if !active_entry(entry)? {
        activate_entry(entry).await?;
    }
    Ok(())
}

async fn deactivate_entry(entry: &FstabRecord) -> Result<()> {
    if !active_entry(entry)? {
        return Ok(());
    }
    let key = mount_identity(entry)?;
    let tool = if entry.fs_type == "swap" {
        "swapoff"
    } else {
        "umount"
    };
    let (ok, out) = run_host_timeout(tool, &["--", &key], 60).await?;
    ensure!(ok && !active_entry(entry)?, "{tool} {key}: {out}");
    Ok(())
}

async fn activate_entry(entry: &FstabRecord) -> Result<()> {
    let key = mount_identity(entry)?;
    let (ok, out) = if entry.fs_type == "swap" {
        let opts = entry
            .options
            .split(',')
            .filter(|o| *o == "discard" || o.starts_with("discard=") || o.starts_with("pri="))
            .collect::<Vec<_>>()
            .join(",");
        if opts.is_empty() {
            run_host_timeout("swapon", &["--", &key], 60).await?
        } else {
            run_host_timeout("swapon", &["-o", &opts, "--", &key], 60).await?
        }
    } else {
        fs::create_dir_all(&key)?;
        run_host_timeout("mount", &["--", &key], 60).await?
    };
    ensure!(
        ok && active_entry(entry)?,
        "could not activate {key}: {out}"
    );
    Ok(())
}

pub(crate) async fn apply_fstab(
    original: &str,
    updated: &str,
    old: Option<&FstabRecord>,
    next: Option<&FstabRecord>,
    unmount: bool,
) -> Result<()> {
    let path = FsPath::new("/etc/fstab");
    let was_active = unmount && old.map(active_entry).transpose()?.unwrap_or(false);
    let mut should_remount = false;
    if let Some(new) = next
        && LiveMounts::read()?.state(new) != MountState::Inactive
    {
        let prior = old
            .filter(|_| was_active)
            .context("target already in use by another mount")?;
        ensure!(
            mount_identity(prior)? == mount_identity(new)?,
            "target is already active"
        );
        should_remount =
            new.fs_type != "swap" && prior.device == new.device && prior.fs_type == new.fs_type;
        if should_remount {
            ensure!(active_entry(new)?, "mount source changed");
        }
    }
    ensure!(
        crate::ops::reader::text(path)? == original,
        "fstab changed before save"
    );
    if original == updated {
        return Ok(());
    }
    let mut wrote = false;
    let mut activated = false;
    let mut remount_attempted = false;
    let result: Result<()> = async {
        if was_active
            && !should_remount
            && let Some(entry) = old
        {
            deactivate_entry(entry).await?;
        }
        ensure!(
            crate::ops::reader::text(path)? == original,
            "fstab changed during update"
        );
        crate::ops::write_atomic(path, updated.as_bytes())?;
        wrote = true;
        reload_mount_units().await?;
        if let Some(entry) = next {
            if should_remount {
                remount_attempted = true;
                let (ok, out) =
                    run_host_timeout("mount", &["-o", "remount", "--", &entry.mount_point], 60)
                        .await?;
                ensure!(ok && active_entry(entry)?, "remount failed: {out}");
            } else if !entry.options.split(',').any(|o| o == "noauto") {
                ensure!(!active_entry(entry)?, "target was activated externally");
                activated = true;
                activate_entry(entry).await?;
            }
        }
        Ok(())
    }
    .await;
    if let Err(cause) = result {
        let mut failures = Vec::new();
        if activated
            && let Some(entry) = next
            && let Err(e) = deactivate_entry(entry).await
        {
            failures.push(e.to_string());
        }
        if wrote {
            if !crate::ops::reader::text(path).is_ok_and(|s| s == updated) {
                failures.push("fstab was modified externally".into());
            } else if let Err(e) = crate::ops::write_atomic(path, original.as_bytes()) {
                failures.push(e.to_string());
            } else if let Err(e) = reload_mount_units().await {
                failures.push(format!("systemd reload failed: {e}"));
            }
        }
        if was_active
            && let Some(entry) = old
            && failures.is_empty()
        {
            if remount_attempted {
                if !matches!(
                    run_host_timeout("mount", &["-o", "remount", "--", &entry.mount_point], 60)
                        .await,
                    Ok((true, _))
                ) {
                    failures.push("previous mount options could not be restored".into());
                }
            } else if !active_entry(entry)?
                && let Err(e) = activate_entry(entry).await
            {
                failures.push(e.to_string());
            }
        }
        if !failures.is_empty() {
            bail!("{cause}; rollback incomplete: {}", failures.join(", "));
        }
        return Err(cause);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editing_fstab_preserves_other_mounts() {
        let fstab_multi = "# Header\nUUID=root / ext4 defaults 0 1\n/swap1 none swap sw 0 0\n/swap2 none swap sw 0 0\n";
        let parsed = parse_fstab_entries(fstab_multi);
        assert_eq!(parsed.len(), 3);
        assert!(is_protected_mount("/"));
        assert!(!is_protected_mount("/mnt/data"));

        let added_fstab = edit_fstab_content(
            fstab_multi,
            None,
            Some(&FstabRecord {
                device: "UUID=data-1".into(),
                mount_point: "/mnt/data".into(),
                fs_type: "ext4".into(),
                options: "defaults,nofail".into(),
                dump: "0".into(),
                pass: "2".into(),
            }),
        );
        assert!(added_fstab.contains("UUID=data-1\t/mnt/data\text4\tdefaults,nofail\t0\t2"));
        // Removing /swap1 must keep /swap2 untouched
        let removed_one_swap = edit_fstab_content(&added_fstab, Some(("/swap1", "none")), None);
        assert!(!removed_one_swap.contains("/swap1"));
        assert!(removed_one_swap.contains("/swap2 none swap sw 0 0"));
    }
}
