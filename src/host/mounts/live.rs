use super::{FstabRecord, mount_identity};
use anyhow::Result;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum MountState {
    Inactive,
    Active,
    Conflict,
}

pub(crate) struct LiveMounts {
    mounts: HashMap<PathBuf, Vec<String>>,
    swaps: HashSet<PathBuf>,
}

pub(super) fn disk_path(raw: &str) -> Option<PathBuf> {
    let path = if raw.starts_with('/') {
        PathBuf::from(raw)
    } else {
        let (tag, id) = raw.split_once('=')?;
        if id.contains('/') || matches!(id, "" | "." | "..") {
            return None;
        }
        let folder = match tag {
            "UUID" => "by-uuid",
            "LABEL" => "by-label",
            "PARTUUID" => "by-partuuid",
            "PARTLABEL" => "by-partlabel",
            _ => return None,
        };
        Path::new("/dev/disk").join(folder).join(id)
    };
    if path
        .components()
        .any(|c| c == std::path::Component::ParentDir)
    {
        return None;
    }
    Some(path.canonicalize().unwrap_or(path))
}

fn same_source(entry: &FstabRecord, actual: &str) -> bool {
    if entry.device == actual {
        return true;
    }
    if entry
        .options
        .split(',')
        .any(|s| matches!(s, "bind" | "rbind"))
    {
        use std::os::unix::fs::MetadataExt;
        return matches!(
            (fs::metadata(&entry.device), fs::metadata(&entry.mount_point)),
            (Ok(a), Ok(b)) if (a.dev(), a.ino()) == (b.dev(), b.ino())
        );
    }
    if !actual.starts_with("/dev/") {
        return false;
    }
    matches!((disk_path(&entry.device), disk_path(actual)), (Some(a), Some(b)) if a == b)
}

impl LiveMounts {
    pub(crate) fn read() -> Result<Self> {
        let mut mounts = HashMap::<PathBuf, Vec<String>>::new();
        let raw = crate::ops::reader::bytes("/proc/self/mounts")?;
        for line in String::from_utf8_lossy(&raw).lines() {
            let mut fields = line.split_whitespace();
            if let (Some(device), Some(target)) = (fields.next(), fields.next()) {
                mounts
                    .entry(target.into())
                    .or_default()
                    .push(device.to_owned());
            }
        }
        let raw = crate::ops::reader::bytes("/proc/swaps")?;
        let swaps = String::from_utf8_lossy(&raw)
            .lines()
            .skip(1)
            .filter_map(|line| disk_path(line.split_whitespace().next()?))
            .collect();
        Ok(Self { mounts, swaps })
    }

    pub(crate) fn state(&self, entry: &FstabRecord) -> MountState {
        if entry.fs_type == "swap" {
            return if mount_identity(entry).is_ok_and(|key| self.swaps.contains(Path::new(&key))) {
                MountState::Active
            } else {
                MountState::Inactive
            };
        }
        match self
            .mounts
            .get(Path::new(&entry.mount_point))
            .map(Vec::as_slice)
        {
            None => MountState::Inactive,
            Some([source]) if same_source(entry, source) => MountState::Active,
            // Never unmount a different device or the top layer of a stacked mount.
            Some(_) => MountState::Conflict,
        }
    }
}
