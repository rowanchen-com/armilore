//! Bound metadata reads and pin each parent before opening the final component.
//! Callers still decide which roots they authorize and how large an archive may be.
use std::{
    fs::File,
    io::{self, Read},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Component, Path, PathBuf},
};

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidInput)
}

fn anchored(dir: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
}

// Resolve the two kernel aliases used by telemetry and the exact fd pinned by
// our file manager. Walk the remainder one component at a time even for fd paths.
fn pin(path: &Path) -> io::Result<File> {
    let mut flags = File::options();
    flags
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_NOFOLLOW | libc::O_DIRECTORY);

    let mut dir = flags.open(if path.is_absolute() { "/" } else { "." })?;
    let mut remaining = path.components();
    if let Ok(rest) = path.strip_prefix("/proc/self/fd") {
        remaining = rest.components();
        let Some(Component::Normal(fd)) = remaining.next() else {
            return Err(invalid());
        };
        if !fd.as_encoded_bytes().iter().all(u8::is_ascii_digit) {
            return Err(invalid());
        }
        dir = flags.open(Path::new("/proc/self/fd").join(fd).join("."))?;
    } else if let Ok(rest) = path.strip_prefix("/proc/self") {
        dir = flags.open("/proc/self/.")?;
        remaining = rest.components();
    } else if let Ok(rest) = path.strip_prefix("/proc/net") {
        dir = flags.open("/proc/self/net")?;
        remaining = rest.components();
    } else if let Ok(rest) = path.strip_prefix("/sys/block") {
        remaining = rest.components();
        dir = flags.open("/sys/block")?;
        if let Some(part) = remaining.next() {
            let Component::Normal(dev) = part else {
                return Err(invalid());
            };
            let target = std::fs::canonicalize(Path::new("/sys/block").join(dev))?;
            if !target.starts_with("/sys/devices") {
                return Err(invalid());
            }
            dir = pin(&target)?;
        }
    }
    for part in remaining {
        match part {
            Component::RootDir | Component::CurDir => continue,
            Component::Normal(segment) => dir = flags.open(anchored(&dir).join(segment))?,
            _ => return Err(invalid()),
        }
    }
    Ok(dir)
}

pub(crate) fn directory(path: impl AsRef<Path>) -> io::Result<File> {
    let dir = pin(path.as_ref())?;
    File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(anchored(&dir).join("."))
}

pub(crate) fn open(path: impl AsRef<Path>) -> io::Result<File> {
    let path = path.as_ref();
    let name = path.file_name().ok_or_else(invalid)?;
    let dir = pin(path.parent().ok_or_else(invalid)?)?;
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY)
        .open(anchored(&dir).join(name))?;
    if !file.metadata()?.is_file() {
        return Err(invalid());
    }
    Ok(file)
}

pub(crate) fn bytes(path: impl AsRef<Path>) -> io::Result<Vec<u8>> {
    const LIMIT: u64 = 16 * 1024 * 1024;
    let file = open(path)?;
    if file.metadata()?.len() > LIMIT {
        return Err(invalid());
    }
    let mut out = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut out)?;
    if out.len() as u64 > LIMIT {
        return Err(invalid());
    }
    Ok(out)
}

pub(crate) fn text(path: impl AsRef<Path>) -> io::Result<String> {
    String::from_utf8(bytes(path)?).map_err(|_| io::Error::from(io::ErrorKind::InvalidData))
}

/// Only for OS-managed aliases, never for a path supplied in an HTTP request.
pub(crate) fn system_text(path: &'static str) -> io::Result<String> {
    text(std::fs::canonicalize(path)?)
}
