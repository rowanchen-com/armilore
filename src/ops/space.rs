//! Estimate space on the filesystem containing the actual destination.
use anyhow::Result;
use std::path::Path;
#[derive(serde::Serialize)]
pub(crate) struct ArchiveSpace {
    required: u64,
    available: u64,
    pub(crate) sufficient: bool,
}

const RESERVE: u64 = 512 * 1024 * 1024;
impl ArchiveSpace {
    pub(crate) fn payload_limit(&self) -> u64 {
        self.available.saturating_sub(RESERVE)
    }
}

pub(crate) fn archive_space(dir: &Path, size: u64) -> Result<ArchiveSpace> {
    let available = free_bytes(dir)?;
    let required = size.saturating_add(RESERVE);
    Ok(ArchiveSpace {
        available,
        required,
        sufficient: available >= required,
    })
}

// Query the path itself, including overlay and bind mounts omitted by device listings.
pub(crate) fn free_bytes(dir: &Path) -> Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes())?;
    let mut data = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and the output is read only on success.
    let stats = unsafe {
        if libc::statvfs(path.as_ptr(), data.as_mut_ptr()) != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        data.assume_init()
    };
    let unit = if stats.f_frsize == 0 {
        stats.f_bsize
    } else {
        stats.f_frsize
    };
    let free = u128::from(unit) * u128::from(stats.f_bavail);
    Ok(u64::try_from(free).unwrap_or(u64::MAX))
}
