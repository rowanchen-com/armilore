//! Package identifiers, version ordering and installation directory conventions.
use super::ActionSpec;
use std::{fs, path::Path};

pub(crate) fn compare_version(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let mut left = a.trim_start_matches('v').split('.');
    let mut right = b.trim_start_matches('v').split('.');
    loop {
        let (x, y) = (left.next(), right.next());
        if x.is_none() && y.is_none() {
            return Ordering::Equal;
        }
        let (x, y) = (x.unwrap_or("0"), y.unwrap_or("0"));
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(l), Ok(r)) => l.cmp(&r),
            (Ok(_), Err(_)) => Ordering::Greater,
            (Err(_), Ok(_)) => Ordering::Less,
            _ => x.cmp(y),
        };
        if ord != Ordering::Equal {
            return ord;
        }
    }
}

pub(super) fn read_versions(app_dir: &Path) -> anyhow::Result<Vec<String>> {
    let mut versions = Vec::new();
    let versions_dir = app_dir.join("versions");
    anyhow::ensure!(
        versions_dir.symlink_metadata()?.is_dir(),
        "invalid versions directory"
    );
    for entry in fs::read_dir(&versions_dir)? {
        let entry = entry?;
        anyhow::ensure!(entry.file_type()?.is_dir(), "expected a release directory");
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("invalid version name"))?;
        anyhow::ensure!(
            valid_release_version(&name),
            "invalid release directory {name}"
        );
        versions.push(name);
    }
    versions.sort_by(|a, b| compare_version(b, a).then_with(|| b.cmp(a)));
    anyhow::ensure!(
        versions
            .windows(2)
            .all(|pair| !compare_version(&pair[0], &pair[1]).is_eq()),
        "equivalent release versions"
    );
    Ok(versions)
}

/// Scoped upgrades stay on the installed line. Otherwise prefer the maintainer's
/// default over a higher, opt-in release. Arbitrary image tags have no ordering.
pub(super) fn recommended_release<'a>(
    current: &str,
    recommended: &'a str,
    actions: &[ActionSpec],
    versions: &'a [String],
    lifecycle: &super::types::LifecycleSpec,
) -> Option<&'a str> {
    let numeric = |v: &str| {
        v.split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
    };
    if !numeric(current)
        || version_subdirectory(actions, current).is_some()
        || !actions
            .iter()
            .any(|a| a.id == "upgrade" && a.resource != "version")
    {
        return None;
    }
    let newer = |target: &str| {
        numeric(target)
            && compare_version(target, current).is_gt()
            && lifecycle.permits_upgrade(current, target)
    };
    if lifecycle.upgrade_scope.is_empty() {
        if newer(recommended) {
            return Some(recommended);
        }
        // A user who already chose a newer line can receive its patch updates.
        return versions
            .iter()
            .map(String::as_str)
            .find(|v| newer(v) && current.split('.').take(2).eq(v.split('.').take(2)));
    }
    versions.iter().map(String::as_str).find(|v| newer(v))
}

pub(super) fn versioned_install(actions: &[ActionSpec]) -> bool {
    actions
        .iter()
        .any(|action| action.id == "install" && action.resource == "version")
}

pub(crate) fn version_subdirectory<'a>(
    actions: &[ActionSpec],
    version: &'a str,
) -> Option<&'a str> {
    versioned_install(actions).then_some(version)
}

pub(super) fn resolve_install_dir(
    root: &str,
    id: &str,
    deployment: &str,
    instance_name: &str,
    subdirectory: Option<&str>,
) -> String {
    let trimmed = root.trim_end_matches('/');
    match (deployment, subdirectory) {
        ("container", _) => format!("{trimmed}/docker/apps/{instance_name}"),
        ("standalone", Some(ver)) if valid_release_version(ver) => {
            format!("{trimmed}/server/{id}/{ver}")
        }
        ("standalone", None) => format!("{trimmed}/server/{id}"),
        _ => String::new(),
    }
}

pub(crate) fn valid_app_id(id: &str) -> bool {
    id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

pub(super) fn valid_field_key(key: &str) -> bool {
    key.len() <= 36
        && key.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub(super) fn numeric_release(version: &str) -> bool {
    (2..=4).contains(&version.split('.').count())
        && version.split('.').all(|part| {
            (1..=8).contains(&part.len())
                && (part == "0" || !part.starts_with('0'))
                && part.bytes().all(|b| b.is_ascii_digit())
        })
}

pub(crate) fn valid_release_version(version: &str) -> bool {
    numeric_release(version)
        || (version.len() == 10
            && version.as_bytes()[4] == b'.'
            && version.as_bytes()[7] == b'.'
            && version.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && jiff::civil::Date::strptime("%Y.%m.%d", version).is_ok())
}
