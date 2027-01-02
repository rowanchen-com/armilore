//! Linux mount boundaries for archives, restore staging and the recycle bin.
use anyhow::{Context, Result, ensure};
use std::{
    collections::HashMap,
    ffi::OsStr,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
};

// mountinfo escapes delimiters even inside a mount's filesystem-relative root.
// Compare in that representation so unrelated non-UTF8 mount names still work.
fn encoded(path: &Path) -> Result<PathBuf> {
    Ok(PathBuf::from(
        path.to_str()
            .context("invalid mount path")?
            .replace('\\', r"\134")
            .replace(' ', r"\040")
            .replace('\t', r"\011")
            .replace('\n', r"\012"),
    ))
}

/// Canonical paths alone cannot distinguish a bind mount of the panel or
/// backup storage from an independent source. Resolve both on their device.
pub(crate) fn verify(path: &Path, allow_root: bool, protected: &[PathBuf]) -> Result<()> {
    let root = encoded(path)?;
    let rows = crate::ops::reader::bytes("/proc/self/mountinfo")
        .context("cannot verify mounted directories")?;
    let mut mounts = HashMap::new();
    for line in rows.split(|b| *b == b'\n').filter(|line| !line.is_empty()) {
        let mut fields = line.split(|b| *b == b' ').skip(2);
        let device = fields.next().context("missing mount device")?;
        let base = Path::new(OsStr::from_bytes(
            fields.next().context("missing mount root")?,
        ));
        let mount = Path::new(OsStr::from_bytes(
            fields.next().context("missing mount point")?,
        ));
        ensure!(
            !mount.starts_with(&root) || (allow_root && mount == root),
            "separate the mounted directory before continuing: {}",
            mount.display()
        );
        mounts.insert(mount, (device, base));
    }
    let locate = |path: &Path| -> Result<(Vec<u8>, PathBuf)> {
        let prefix = path
            .ancestors()
            .find(|p| mounts.contains_key(*p))
            .context("missing mount information")?;
        let (device, base) = mounts[prefix];
        Ok((device.to_vec(), base.join(path.strip_prefix(prefix)?)))
    };
    let (dev, source) = locate(&root)?;
    for other in protected {
        let (other_dev, data) = locate(&encoded(other)?)?;
        ensure!(
            dev != other_dev || (!source.starts_with(&data) && !data.starts_with(&source)),
            "directory mount overlaps protected data"
        );
    }
    Ok(())
}
