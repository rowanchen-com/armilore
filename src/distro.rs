//! Pure-Linux distribution compatibility layer: parses `/etc/os-release`, enforces the
//! modern Linux support policy (no CentOS, no EOL distros), and maps package managers,
//! firewall defaults, SELinux/AppArmor state, and service unit / configuration paths across
//! Debian 11+, Ubuntu 22.04+, OpenCloudOS 9+, Alibaba Cloud Linux 3+, Rocky/Alma/RHEL/OL 9+,
//! openEuler 22.03+, Anolis 23+, and Fedora 40+.

use serde::Serialize;
use std::collections::HashMap;
#[cfg(target_os = "linux")]
use std::fs;
#[cfg(target_os = "linux")]
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct DistroProfile {
    pub os: String,
    pub id: String,
    pub family: String,
    pub pretty_name: String,
    pub version: String,
    pub supported: bool,
    pub support_tier: String,
    pub support_reason: String,
    pub package_manager: String,
    pub init_system: String,
    pub preferred_firewall: String,
    pub nginx_conf_path: String,
    pub nginx_sites_dir: String,
    pub php_fpm_unit_pattern: String,
    pub mysql_unit: String,
    pub mariadb_unit: String,
    pub postgresql_unit: String,
    pub redis_unit: String,
    pub selinux: String,
    pub apparmor: String,
}

fn parse_major_minor(raw: &str) -> Option<(u32, u32)> {
    let trimmed = raw.trim().trim_start_matches('v');
    let mut parts = trimmed
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty());
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    Some((major, minor))
}

fn version_at_least(raw: &str, min_major: u32, min_minor: u32) -> bool {
    parse_major_minor(raw)
        .is_some_and(|(maj, min)| maj > min_major || (maj == min_major && min >= min_minor))
}

/// Evaluates whether a Linux distribution ID + VERSION_ID meets Armilore's modern Linux policy.
/// Returns `(supported, tier, reason)`.
pub fn evaluate_support(id: &str, version: &str) -> (bool, &'static str, String) {
    match id {
        "centos" => (
            false,
            "unsupported",
            "CentOS is EOL and unsupported; use Debian 11+, Ubuntu 22.04+, OpenCloudOS 9+, Alibaba Cloud Linux 3+, Rocky 9+, or AlmaLinux 9+".into(),
        ),
        "debian" => {
            if version_at_least(version, 12, 0) {
                (true, "recommended", String::new())
            } else if version_at_least(version, 11, 0) {
                (true, "compatible", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("Debian {version} is too old; Debian 11+ is required (Debian 12/13+ recommended)"),
                )
            }
        }
        "ubuntu" => {
            if version_at_least(version, 22, 4) {
                (true, "recommended", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("Ubuntu {version} is EOL; Ubuntu 22.04 LTS+ is required"),
                )
            }
        }
        "opencloudos" => {
            if version_at_least(version, 9, 0) {
                (true, "recommended", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("OpenCloudOS {version} is too old; OpenCloudOS 9+ is required"),
                )
            }
        }
        "alinux" => {
            if version_at_least(version, 3, 0) {
                (true, "recommended", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("Alibaba Cloud Linux {version} is too old; Alibaba Cloud Linux 3+ is required"),
                )
            }
        }
        "rocky" | "almalinux" => {
            if version_at_least(version, 9, 0) {
                (true, "recommended", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("{id} {version} is too old; version 9+ is required"),
                )
            }
        }
        "rhel" | "ol" => {
            if version_at_least(version, 9, 0) {
                (true, "compatible", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("{id} {version} is too old; version 9+ is required"),
                )
            }
        }
        "openeuler" => {
            if version_at_least(version, 22, 3) {
                (true, "compatible", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("openEuler {version} is too old; openEuler 22.03 LTS+ is required"),
                )
            }
        }
        "anolis" => {
            if version_at_least(version, 23, 0) {
                (true, "compatible", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("Anolis OS {version} is too old; Anolis OS 23+ is required"),
                )
            }
        }
        "fedora" => {
            if version_at_least(version, 40, 0) {
                (true, "compatible", String::new())
            } else {
                (
                    false,
                    "unsupported",
                    format!("Fedora {version} is EOL; Fedora 40+ is required"),
                )
            }
        }
        "alpine" => (
            false,
            "unsupported",
            "Alpine Linux (OpenRC/musl) is not supported as a panel host; use a modern systemd Linux distro".into(),
        ),
        _ => (
            false,
            "unsupported",
            format!("Unsupported distribution '{id}'; use Debian 11+, Ubuntu 22.04+, OpenCloudOS 9+, Alibaba Cloud Linux 3+, Rocky 9+, or AlmaLinux 9+"),
        ),
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_os_release(raw: &str) -> DistroProfile {
    let mut kv = HashMap::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let unquoted = v.trim().trim_matches('"').trim_matches('\'').to_string();
            kv.insert(k.trim().to_string(), unquoted);
        }
    }

    let id = kv
        .get("ID")
        .cloned()
        .unwrap_or_else(|| "linux".to_string())
        .to_ascii_lowercase();
    let id_like = kv
        .get("ID_LIKE")
        .cloned()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let pretty_name = kv.get("PRETTY_NAME").cloned().unwrap_or_else(|| id.clone());
    let version = kv.get("VERSION_ID").cloned().unwrap_or_default();

    let (supported, tier, support_reason) = evaluate_support(&id, &version);

    let is_debian = matches!(id.as_str(), "debian" | "ubuntu")
        || (id != "centos" && (id_like.contains("debian") || id_like.contains("ubuntu")));
    let is_dnf_rhel = matches!(
        id.as_str(),
        "opencloudos"
            | "alinux"
            | "rocky"
            | "almalinux"
            | "rhel"
            | "ol"
            | "openeuler"
            | "anolis"
            | "fedora"
    ) || (id != "centos"
        && (id_like.contains("rhel") || id_like.contains("fedora")));

    if is_debian {
        DistroProfile {
            os: "linux".into(),
            id,
            family: "debian".into(),
            pretty_name,
            version,
            supported,
            support_tier: tier.into(),
            support_reason,
            package_manager: "apt".into(),
            init_system: "systemd".into(),
            preferred_firewall: "ufw".into(),
            nginx_conf_path: "/etc/nginx/nginx.conf".into(),
            nginx_sites_dir: "/etc/nginx/sites-available".into(),
            php_fpm_unit_pattern: "php{version}-fpm".into(),
            mysql_unit: "mysql".into(),
            mariadb_unit: "mariadb".into(),
            postgresql_unit: "postgresql".into(),
            redis_unit: "redis-server".into(),
            selinux: "disabled".into(),
            apparmor: "available".into(),
        }
    } else if is_dnf_rhel {
        DistroProfile {
            os: "linux".into(),
            id,
            family: "rhel".into(),
            pretty_name,
            version,
            supported,
            support_tier: tier.into(),
            support_reason,
            package_manager: "dnf".into(),
            init_system: "systemd".into(),
            preferred_firewall: "firewalld".into(),
            nginx_conf_path: "/etc/nginx/nginx.conf".into(),
            nginx_sites_dir: "/etc/nginx/conf.d".into(),
            php_fpm_unit_pattern: "php-fpm".into(),
            mysql_unit: "mysqld".into(),
            mariadb_unit: "mariadb".into(),
            postgresql_unit: "postgresql".into(),
            redis_unit: "redis".into(),
            selinux: "available".into(),
            apparmor: "disabled".into(),
        }
    } else {
        DistroProfile {
            os: "linux".into(),
            id,
            family: "unsupported".into(),
            pretty_name,
            version,
            supported: false,
            support_tier: "unsupported".into(),
            support_reason,
            package_manager: "unsupported".into(),
            init_system: "unknown".into(),
            preferred_firewall: "none".into(),
            nginx_conf_path: "/etc/nginx/nginx.conf".into(),
            nginx_sites_dir: "/etc/nginx/conf.d".into(),
            php_fpm_unit_pattern: "php-fpm".into(),
            mysql_unit: "mysqld".into(),
            mariadb_unit: "mariadb".into(),
            postgresql_unit: "postgresql".into(),
            redis_unit: "redis".into(),
            selinux: "unknown".into(),
            apparmor: "unknown".into(),
        }
    }
}

pub fn detect() -> DistroProfile {
    #[cfg(target_os = "linux")]
    {
        let raw = fs::read_to_string("/etc/os-release").unwrap_or_default();
        let mut profile = parse_os_release(&raw);
        if Path::new("/run/systemd/system").is_dir() {
            profile.init_system = "systemd".into();
        } else if Path::new("/run/openrc").is_dir() {
            profile.init_system = "openrc".into();
            profile.supported = false;
            profile.support_tier = "unsupported".into();
            if profile.support_reason.is_empty() {
                profile.support_reason = "systemd is required; OpenRC is not supported".into();
            }
        }
        profile.selinux = match fs::read_to_string("/sys/fs/selinux/enforce") {
            Ok(v) if v.trim() == "1" => "enforcing".into(),
            Ok(_) => "permissive".into(),
            Err(_) => "disabled".into(),
        };
        profile.apparmor = match fs::read_to_string("/sys/module/apparmor/parameters/enabled") {
            Ok(v) if v.trim().eq_ignore_ascii_case("y") => "enabled".into(),
            _ => "disabled".into(),
        };
        profile
    }

    #[cfg(not(target_os = "linux"))]
    {
        DistroProfile {
            os: std::env::consts::OS.into(),
            id: std::env::consts::OS.into(),
            family: "development".into(),
            pretty_name: format!("{} (Development Preview — Linux Only in Production)", std::env::consts::OS),
            version: String::new(),
            supported: false,
            support_tier: "development".into(),
            support_reason: "Armilore is a Linux-only server panel; deploy on Debian 11+, Ubuntu 22.04+, OpenCloudOS 9+, Alibaba Cloud Linux 3+, Rocky 9+, or AlmaLinux 9+".into(),
            package_manager: "none".into(),
            init_system: "none".into(),
            preferred_firewall: "none".into(),
            nginx_conf_path: String::new(),
            nginx_sites_dir: String::new(),
            php_fpm_unit_pattern: String::new(),
            mysql_unit: String::new(),
            mariadb_unit: String::new(),
            postgresql_unit: String::new(),
            redis_unit: String::new(),
            selinux: "n/a".into(),
            apparmor: "n/a".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_modern_linux_matrix_and_rejects_centos_and_eol() {
        // Recommended tier
        let deb12 = parse_os_release(
            "ID=debian\nVERSION_ID=\"12\"\nPRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"",
        );
        assert!(deb12.supported);
        assert_eq!(deb12.support_tier, "recommended");
        assert_eq!(deb12.package_manager, "apt");
        assert_eq!(deb12.preferred_firewall, "ufw");

        let ubuntu22 =
            parse_os_release("ID=ubuntu\nVERSION_ID=\"22.04\"\nPRETTY_NAME=\"Ubuntu 22.04.5 LTS\"");
        assert!(ubuntu22.supported);
        assert_eq!(ubuntu22.support_tier, "recommended");

        // OpenCloudOS 9 (Tencent Cloud) — note: no ID_LIKE=rhel!
        let ocos9 = parse_os_release(
            "ID=\"opencloudos\"\nVERSION_ID=\"9.2\"\nPRETTY_NAME=\"OpenCloudOS 9.2\"",
        );
        assert!(ocos9.supported);
        assert_eq!(ocos9.support_tier, "recommended");
        assert_eq!(ocos9.family, "rhel");
        assert_eq!(ocos9.package_manager, "dnf");
        assert_eq!(ocos9.preferred_firewall, "firewalld");
        assert_eq!(ocos9.nginx_sites_dir, "/etc/nginx/conf.d");
        assert_eq!(ocos9.redis_unit, "redis");

        // Alibaba Cloud Linux 3
        let alinux3 = parse_os_release(
            "ID=\"alinux\"\nID_LIKE=\"rhel fedora centos\"\nVERSION_ID=\"3\"\nPRETTY_NAME=\"Alibaba Cloud Linux 3 (Soaring Falcon)\"",
        );
        assert!(alinux3.supported);
        assert_eq!(alinux3.support_tier, "recommended");
        assert_eq!(alinux3.family, "rhel");
        assert_eq!(alinux3.package_manager, "dnf");

        let rocky9 = parse_os_release(
            "ID=\"rocky\"\nID_LIKE=\"rhel centos fedora\"\nVERSION_ID=\"9.4\"\nPRETTY_NAME=\"Rocky Linux 9.4\"",
        );
        assert!(rocky9.supported);
        assert_eq!(rocky9.support_tier, "recommended");

        // Compatible tier: Debian 11 + openEuler 22.03 + Anolis 23
        let deb11 = parse_os_release(
            "ID=debian\nVERSION_ID=\"11\"\nPRETTY_NAME=\"Debian GNU/Linux 11 (bullseye)\"",
        );
        assert!(deb11.supported);
        assert_eq!(deb11.support_tier, "compatible");

        let oe22 = parse_os_release(
            "ID=\"openEuler\"\nVERSION_ID=\"22.03\"\nPRETTY_NAME=\"openEuler 22.03 (LTS-SP4)\"",
        );
        assert!(oe22.supported);
        assert_eq!(oe22.support_tier, "compatible");
        assert_eq!(oe22.package_manager, "dnf");

        let anolis23 =
            parse_os_release("ID=\"anolis\"\nVERSION_ID=\"23\"\nPRETTY_NAME=\"Anolis OS 23\"");
        assert!(anolis23.supported);
        assert_eq!(anolis23.support_tier, "compatible");

        // Explicitly rejected: CentOS (all), Debian 10, Ubuntu 20.04, OpenCloudOS 8, Alinux 2, Rocky 8, Alpine
        for raw in [
            "ID=\"centos\"\nVERSION_ID=\"7\"\nPRETTY_NAME=\"CentOS Linux 7\"",
            "ID=\"centos\"\nVERSION_ID=\"9\"\nPRETTY_NAME=\"CentOS Stream 9\"",
            "ID=debian\nVERSION_ID=\"10\"\nPRETTY_NAME=\"Debian 10\"",
            "ID=ubuntu\nVERSION_ID=\"20.04\"\nPRETTY_NAME=\"Ubuntu 20.04 LTS\"",
            "ID=\"opencloudos\"\nVERSION_ID=\"8.8\"\nPRETTY_NAME=\"OpenCloudOS 8.8\"",
            "ID=\"alinux\"\nVERSION_ID=\"2.1903\"\nPRETTY_NAME=\"Alibaba Cloud Linux 2\"",
            "ID=\"rocky\"\nVERSION_ID=\"8.10\"\nPRETTY_NAME=\"Rocky Linux 8.10\"",
            "ID=alpine\nVERSION_ID=3.20.1\nPRETTY_NAME=\"Alpine Linux v3.20\"",
        ] {
            let p = parse_os_release(raw);
            assert!(!p.supported, "expected unsupported for: {raw}");
            assert_eq!(p.support_tier, "unsupported");
            assert!(!p.support_reason.is_empty());
        }
    }
}
