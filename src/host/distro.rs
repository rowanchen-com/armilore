//! Supported host releases. Distribution IDs are exact, point releases may
//! extend a listed version, and Ubuntu is restricted to the listed LTS series.
use anyhow::{Result, ensure};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct Distribution {
    id: &'static str,
    name: &'static str,
    versions: &'static [&'static str],
    manager: &'static str,
}

const SYSTEMS: &[Distribution] = &[
    Distribution {
        id: "debian",
        name: "Debian",
        versions: &["12", "13"],
        manager: "apt",
    },
    Distribution {
        id: "ubuntu",
        name: "Ubuntu",
        versions: &["22.04", "24.04", "26.04"],
        manager: "apt",
    },
    Distribution {
        id: "rocky",
        name: "Rocky Linux",
        versions: &["9", "10"],
        manager: "dnf",
    },
    Distribution {
        id: "almalinux",
        name: "AlmaLinux",
        versions: &["9", "10"],
        manager: "dnf",
    },
    Distribution {
        id: "opencloudos",
        name: "OpenCloudOS",
        versions: &["9"],
        manager: "dnf",
    },
];

#[derive(Serialize)]
pub struct DistroProfile {
    pub id: String,
    pub version: String,
    pub arch: &'static str,
    pretty_name: String,
    pub supported: bool,
    supported_systems: &'static [Distribution],
    package_manager: Option<&'static str>,
    init_system: Option<&'static str>,
    selinux: &'static str,
    apparmor: &'static str,
}

pub(crate) fn in_series(version: &str, series: &str) -> bool {
    version == series
        || version
            .strip_prefix(series)
            .is_some_and(|rest| rest.starts_with('.'))
}

fn distribution(id: &str, version: &str) -> Option<&'static Distribution> {
    if !version
        .split('.')
        .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    SYSTEMS
        .iter()
        .find(|d| d.id == id && d.versions.iter().any(|v| in_series(version, v)))
}

pub fn detect() -> DistroProfile {
    let raw = crate::ops::reader::system_text("/etc/os-release").unwrap_or_default();
    let field = |key: &str| {
        raw.lines()
            .filter_map(|line| line.split_once('='))
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v.trim().trim_matches(['"', '\'']).to_owned())
            .unwrap_or_default()
    };
    let id = field("ID").to_ascii_lowercase();
    let version = field("VERSION_ID");
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "amd64",
        other => other,
    };
    let os = distribution(&id, &version);
    let systemd = Path::new("/run/systemd/system").is_dir();
    DistroProfile {
        id,
        version,
        arch,
        pretty_name: field("PRETTY_NAME"),
        supported: matches!(arch, "amd64" | "arm64") && os.is_some() && systemd,
        supported_systems: SYSTEMS,
        package_manager: os.map(|d| d.manager),
        init_system: systemd.then_some("systemd"),
        selinux: match crate::ops::reader::text("/sys/fs/selinux/enforce") {
            Ok(v) if v.trim() == "1" => "enforcing",
            Ok(_) => "permissive",
            Err(_) => "disabled",
        },
        apparmor: match crate::ops::reader::text("/sys/module/apparmor/parameters/enabled") {
            Ok(v) if v.trim().eq_ignore_ascii_case("y") => "enabled",
            _ => "disabled",
        },
    }
}

pub(crate) fn ensure_supported() -> Result<()> {
    let host = detect();
    ensure!(
        host.supported,
        "unsupported host: {} {} ({}, systemd required)",
        host.id,
        host.version,
        host.arch
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_only_listed_release_series() {
        for system in SYSTEMS {
            for version in system.versions {
                assert!(distribution(system.id, version).is_some());
                assert!(distribution(system.id, &format!("{version}.5")).is_some());
            }
        }
        for (id, version) in [
            ("debian", "9"),
            ("debian", "14"),
            ("debian", "120"),
            ("ubuntu", "99.99"),
            ("ubuntu", "24"),
            ("ubuntu", "26.04rc1"),
            ("rocky", "0.1"),
            ("almalinux", "0.1"),
            ("opencloudos", "9."),
            ("other", "9.1"),
        ] {
            assert!(distribution(id, version).is_none(), "{id} {version}");
        }
    }
}
