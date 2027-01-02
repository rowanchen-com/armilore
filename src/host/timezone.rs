//! Shared IANA identifiers for the host tools and scheduled tasks.
use jiff::tz::{self, TimeZone};
use std::fs;

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.len() <= 128
        && name.split('/').all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_+-".contains(&b))
        })
        && !matches!(name, "localtime" | "posixrules" | "Etc/Unknown")
        && !name.starts_with("right/")
        && !name.starts_with("posix/")
}

pub(crate) fn names() -> Vec<String> {
    let mut names: Vec<_> = tz::db()
        .available()
        .filter(|n| valid_name(n.as_str()))
        .map(|n| n.as_str().to_owned())
        .collect();
    names.push("UTC".to_owned());
    names.sort_unstable();
    names.dedup();
    names
}

pub(crate) fn resolve(name: &str) -> Option<TimeZone> {
    if name == "UTC" {
        Some(TimeZone::UTC)
    } else if valid_name(name) {
        TimeZone::get(name).ok()
    } else {
        None
    }
}

fn parse_zoneinfo_path(path: &str) -> Option<String> {
    let (_, tz) = path.rsplit_once("zoneinfo/")?;
    let trimmed = tz.trim().trim_matches('/');
    if valid_name(trimmed) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Prefer the zoneinfo link. Debian and Ubuntu may also record the zone in /etc/timezone.
pub(crate) fn current() -> String {
    if let Ok(link) =
        fs::canonicalize("/etc/localtime").or_else(|_| fs::read_link("/etc/localtime"))
        && let Some(tz) = parse_zoneinfo_path(&link.to_string_lossy())
    {
        return tz;
    }
    crate::ops::reader::text("/etc/timezone")
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_zoneinfo_symlinks() {
        assert_eq!(
            parse_zoneinfo_path("/usr/share/zoneinfo/Asia/Shanghai").as_deref(),
            Some("Asia/Shanghai")
        );
        assert_eq!(
            parse_zoneinfo_path("../usr/share/zoneinfo/Etc/UTC").as_deref(),
            Some("Etc/UTC")
        );
        assert!(parse_zoneinfo_path("/etc/localtime").is_none());
    }
}
