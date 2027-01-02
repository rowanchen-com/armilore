//! Shared discovery for managed processes and their alert targets.
pub(crate) mod definition;
mod inventory;
pub(crate) mod status;
pub(crate) use inventory::list;
pub(crate) mod lifecycle;
pub(crate) mod release;
use anyhow::{Result, ensure};
use std::{collections::BTreeMap, fs};

const SVC_PREFIX: &str = "armilore-svc-";

pub(crate) fn valid_daemon_name(raw: &str) -> Result<String> {
    let s = raw.trim().to_ascii_lowercase();
    ensure!(
        !s.is_empty()
            && s.len() <= 48
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
        "daemon name must be 1-48 chars [a-z0-9-_]"
    );
    Ok(s)
}

pub(crate) fn unit(name: &str) -> String {
    format!("{SVC_PREFIX}{name}.service")
}

pub(crate) fn name_from_unit(unit: &str) -> Option<&str> {
    let name = unit.strip_prefix(SVC_PREFIX)?.strip_suffix(".service")?;
    valid_daemon_name(name)
        .is_ok_and(|v| v == name)
        .then_some(name)
}

pub(crate) fn directory() -> &'static std::path::Path {
    std::path::Path::new("/etc/systemd/system")
}

pub(crate) fn definition_text(name: &str) -> Result<String> {
    let path = directory().join(unit(&valid_daemon_name(name)?));
    ensure!(
        path.symlink_metadata()?.is_file(),
        "invalid managed service definition"
    );
    Ok(crate::ops::reader::text(path)?)
}

/// Never turn a directory error or partial listing into mass removals.
pub(crate) fn inventory() -> Result<BTreeMap<String, String>> {
    let mut units = BTreeMap::new();
    let dir = fs::read_dir(directory())?;
    for entry in dir {
        let entry = entry?;
        let file = entry.file_name().to_string_lossy().into_owned();
        if let Some(name) = name_from_unit(&file)
            && entry.file_type()?.is_file()
        {
            units.insert(name.to_owned(), file);
        }
    }
    Ok(units)
}
