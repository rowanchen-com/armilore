//! Data-root layout, the panel configuration file and small shared helpers.

use anyhow::{Context, Result};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const BUILD_CHANNEL: &str = match option_env!("ARMILORE_BUILD_CHANNEL") {
    Some(channel) => channel,
    None => "local",
};
pub const BUILD_ID: Option<&str> = option_env!("ARMILORE_BUILD_ID");
pub const BUILD_SHA: Option<&str> = option_env!("ARMILORE_BUILD_SHA");
pub const BUILD_TIME: Option<&str> = option_env!("ARMILORE_BUILD_TIME");
pub const LICENSE_TEXT: &str = concat!(include_str!("../NOTICE"), "\n", include_str!("../LICENSE"));

pub fn source_url() -> String {
    let repo = env!("CARGO_PKG_REPOSITORY");
    match BUILD_SHA {
        Some(sha) => format!("{repo}/tree/{sha}"),
        None => repo.to_owned(),
    }
}

/// Directories under the data root (`/opt/armilore` in production).
///
/// Top-level layout is strictly capped to 4 cleanly separated domains:
/// - `panel/`  — panel-owned config, database, certs, logs, recovery snapshots, appstore cache & tmp
/// - `docker/` — container compose stacks and container app data (`docker/apps/`, `docker/compose/`)
/// - `sites/`  — website document roots
/// - `backup/` — backups and restore archives (`0700` on Unix)
#[derive(Debug, Clone)]
pub struct Layout {
    pub root: PathBuf,
    panel_dir: PathBuf,
    conf_dir: PathBuf,
    pub data_dir: PathBuf,
    cert_dir: PathBuf,
    pub site_cert_dir: PathBuf,
    logs_dir: PathBuf,
    pub recovery_dir: PathBuf,
    pub appstore_dir: PathBuf,
    tmp_dir: PathBuf,
    pub docker_dir: PathBuf,
    pub sites_dir: PathBuf,
    pub backup_dir: PathBuf,
}

/// Shared public challenge files. Keep them outside the private panel certificate tree.
pub(crate) fn acme_webroot(root: &Path) -> PathBuf {
    root.join("docker/sites-runtime/acme")
}

impl Layout {
    pub fn new(root: impl AsRef<Path>) -> Self {
        let root = root.as_ref().to_path_buf();
        let panel_dir = root.join("panel");
        let cert_dir = panel_dir.join("cert");
        Self {
            conf_dir: panel_dir.join("conf"),
            data_dir: panel_dir.join("data"),
            site_cert_dir: cert_dir.join("sites"),
            cert_dir,
            logs_dir: panel_dir.join("logs"),
            recovery_dir: panel_dir.join("recovery"),
            appstore_dir: panel_dir.join("appstore"),
            tmp_dir: panel_dir.join("tmp"),
            panel_dir,
            docker_dir: root.join("docker"),
            sites_dir: root.join("sites"),
            backup_dir: root.join("backup"),
            root,
        }
    }

    /// Creates core directories. On Unix every directory holding secrets, logs, database files,
    /// recovery snapshots, temp files, or backups is restricted to owner-only (`0700`).
    pub fn ensure_dirs(&self) -> Result<()> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};

        for dir in [
            &self.panel_dir,
            &self.conf_dir,
            &self.data_dir,
            &self.cert_dir,
            &self.site_cert_dir,
            &self.logs_dir,
            &self.recovery_dir,
            &self.tmp_dir,
            &self.docker_dir,
            &self.sites_dir,
            &self.backup_dir,
        ] {
            fs::create_dir_all(dir)?;
            if dir == &self.data_dir
                || dir == &self.cert_dir
                || dir == &self.site_cert_dir
                || dir == &self.conf_dir
                || dir == &self.logs_dir
                || dir == &self.recovery_dir
                || dir == &self.backup_dir
                || dir == &self.tmp_dir
            {
                anyhow::ensure!(
                    fs::symlink_metadata(dir)?.is_dir(),
                    "expected private directory"
                );
                fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
            }
        }
        anyhow::ensure!(
            self.docker_dir.symlink_metadata()?.is_dir(),
            "invalid Docker data directory"
        );
        for (subdir, mode) in [
            ("sites-runtime", 0o711),
            ("sites-runtime/acme", 0o711),
            ("sites-runtime/auth", 0o700),
            ("sites-runtime/cache", 0o711),
            ("run", 0o700),
            ("run/php", 0o711),
        ] {
            let path = self.docker_dir.join(subdir);
            fs::DirBuilder::new()
                .recursive(true)
                .mode(mode)
                .create(&path)?;
            let metadata = path.symlink_metadata()?;
            anyhow::ensure!(metadata.is_dir(), "invalid shared runtime directory");
            // Basic Auth grants Nginx workers traversal when publishing password files.
            if subdir == "sites-runtime/auth" && metadata.permissions().mode() & 0o7777 == 0o711 {
                continue;
            }
            fs::set_permissions(&path, fs::Permissions::from_mode(mode))?;
        }
        Ok(())
    }

    /// Held across the service lifetime or an offline restore. SQLite handles page locking.
    pub fn lock_service(&self) -> Result<fs::File> {
        use std::os::unix::fs::OpenOptionsExt;
        let file = fs::OpenOptions::new()
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.data_dir.join("service.lock"))?;
        file.try_lock().map_err(|err| {
            anyhow::anyhow!("data root busy; stop the Armilore service and retry: {err}")
        })?;
        Ok(file)
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("armilore.db")
    }

    pub(crate) fn panel_dir(&self) -> &Path {
        &self.panel_dir
    }

    pub fn tmp_dir(&self) -> &Path {
        &self.tmp_dir
    }

    pub fn logs_dir(&self) -> &Path {
        &self.logs_dir
    }

    pub fn appstore_dir(&self) -> &Path {
        &self.appstore_dir
    }

    pub(crate) fn cert_dir(&self) -> &Path {
        &self.cert_dir
    }

    pub fn site_cert_dir(&self) -> &Path {
        &self.site_cert_dir
    }

    pub fn config_path(&self) -> PathBuf {
        self.conf_dir.join("panel.json")
    }

    /// Generated first-admin credentials, removed once the password is changed.
    pub fn initial_login_path(&self) -> PathBuf {
        self.conf_dir.join("initial-login.txt")
    }

    pub fn panel_cert_path(&self) -> PathBuf {
        self.cert_dir.join("panel.crt")
    }

    pub fn panel_key_path(&self) -> PathBuf {
        self.cert_dir.join("panel.key")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PanelConfig {
    #[serde(default)]
    pub policy: AccessPolicy,
    pub listen: String,
    pub entrance: String,
    pub tls_enabled: bool,
    pub bind_domain_enabled: bool,
    pub bind_domain: String,
    #[serde(default)]
    pub system_ip: String,
    pub locale: String,
    pub cert_mode: String,
    #[serde(default = "default_panel_name")]
    pub panel_name: String,
    #[serde(default)]
    pub panel_logo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct AccessPolicy {
    pub allow_ips: String,
    pub trusted_proxies: String,
    pub session_minutes: u32,
    pub entrance_response: u16,
    pub proxy: String,
}

impl Default for AccessPolicy {
    fn default() -> Self {
        Self {
            allow_ips: String::new(),
            trusted_proxies: String::new(),
            session_minutes: 10080,
            entrance_response: 0,
            proxy: String::new(),
        }
    }
}

fn default_panel_name() -> String {
    "Armilore".into()
}

impl Default for PanelConfig {
    fn default() -> Self {
        Self {
            listen: "0.0.0.0:18080".to_string(),
            entrance: random_alnum(12),
            policy: AccessPolicy::default(),
            tls_enabled: true,
            bind_domain_enabled: false,
            bind_domain: String::new(),
            system_ip: String::new(),
            locale: "zh-CN".to_string(),
            cert_mode: "self_signed".to_string(),
            panel_name: default_panel_name(),
            panel_logo: String::new(),
        }
    }
}

impl PanelConfig {
    /// Check before starting a listener or taking a running panel offline for an upgrade.
    pub fn check_entrance(&self) -> Result<()> {
        anyhow::ensure!(
            valid_entrance(&self.entrance),
            "invalid or reserved entrance, choose a different --entrance or run armilore reset-entrance"
        );
        Ok(())
    }

    pub fn login_origin(&self, listen: std::net::SocketAddr) -> String {
        let scheme = if self.tls_enabled { "https" } else { "http" };
        let authority = if self.bind_domain_enabled {
            format!("{}:{}", self.bind_domain, listen.port())
        } else if listen.ip().is_unspecified() {
            format!("<host>:{}", listen.port())
        } else {
            listen.to_string().replace('%', "%25")
        };
        format!("{scheme}://{authority}")
    }

    pub fn load(path: &Path) -> Result<Self> {
        use std::io::Read;
        let file = crate::ops::reader::open(path)
            .with_context(|| format!("cannot read panel configuration {}", path.display()))?;
        anyhow::ensure!(
            file.metadata()?.is_file(),
            "invalid panel configuration file"
        );
        let mut raw = String::new();
        const LIMIT: u64 = 1024 * 1024;
        file.take(LIMIT + 1).read_to_string(&mut raw)?;
        anyhow::ensure!(raw.len() as u64 <= LIMIT, "panel configuration too large");
        let mut cfg: PanelConfig = serde_json::from_str(&raw)?;
        // Keep invalid legacy values readable by `status` and `reset-entrance`.
        // The server validates the final value after applying CLI overrides.
        cfg.entrance = cfg.entrance.trim().trim_matches('/').to_owned();
        Ok(cfg)
    }

    pub fn load_or_create(path: &Path) -> Result<Self> {
        if path.try_exists()? {
            return Self::load(path);
        }
        let cfg = Self::default();
        cfg.save(path)?;
        Ok(cfg)
    }

    /// Writes the file atomically: a new owner-only temp file, fsync, then rename.
    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let data = serde_json::to_string_pretty(self)?;
        let temp = path.with_file_name(format!(".panel-{}", random_alnum(16)));
        let mut opts = fs::OpenOptions::new();
        opts.create_new(true).write(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&temp)?;
        let res = (|| -> Result<()> {
            f.write_all(data.as_bytes())?;
            f.sync_all()?;
            drop(f);
            fs::rename(&temp, path)?;
            Ok(())
        })();
        if res.is_err() {
            let _ = fs::remove_file(&temp);
        }
        res?;
        Ok(())
    }
}

/// An empty value selects the address detected on the host. Parse the entire
/// literal, including IPv4-mapped IPv6 addresses, without trimming user input.
pub fn valid_system_ip(value: &str) -> bool {
    value.is_empty()
        || value.parse::<std::net::IpAddr>().is_ok_and(|addr| {
            let ip = addr.to_canonical();
            !ip.is_loopback() && !ip.is_unspecified()
        })
}

/// An ASCII DNS name, without a port or trailing dot.
pub fn valid_bind_domain(domain: &str) -> bool {
    !domain.is_empty()
        && domain.len() <= 253
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

/// The entrance must be distinct from every top-level browser and API route.
pub fn valid_entrance(slug: &str) -> bool {
    const RESERVED: &[&str] = &[
        "api",
        "assets",
        "login",
        "apps",
        "monitor",
        "websites",
        "runtimes",
        "certificates",
        "databases",
        "containers",
        "files",
        "terminal",
        "schedules",
        "firewall",
        "system",
        "nodes",
        "backups",
        "tasks",
        "logs",
        "mcp",
        "settings",
    ];
    (6..=64).contains(&slug.len())
        && slug
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        && !RESERVED.iter().any(|name| slug.eq_ignore_ascii_case(name))
}

/// Random string from an alphabet without look-alike characters (no 0/O, 1/l/I).
pub fn random_alnum(len: usize) -> String {
    const CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut rng = rand::rng();
    (0..len)
        .map(|_| CHARSET[rng.random_range(0..CHARSET.len())] as char)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_ip_is_automatic_or_a_host_literal() {
        for value in ["", "10.0.0.1", "2001:db8::1", "192.0.2.1"] {
            assert!(valid_system_ip(value));
        }
        for value in [
            "127.1.2.3",
            "::1",
            "::ffff:127.0.0.1",
            "::",
            "0.0.0.0",
            "1.1.1.1\n",
            " ::2",
            "host",
            "10.0.0.1:80",
        ] {
            assert!(!valid_system_ip(value));
        }
    }

    #[test]
    fn ensure_dirs_creates_four_domains_and_shared_mounts() {
        use std::os::unix::fs::PermissionsExt;

        let base = std::env::temp_dir().join(format!("armilore-layout-{}", random_alnum(10)));
        let layout = Layout::new(&base);
        layout.ensure_dirs().expect("ensure_dirs");

        let mut top: Vec<String> = fs::read_dir(&base)
            .expect("read root")
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        top.sort();
        assert_eq!(top, vec!["backup", "docker", "panel", "sites"]);
        assert!(acme_webroot(&base).is_dir());
        for subdir in ["sites-runtime/auth", "sites-runtime/cache", "run/php"] {
            assert!(layout.docker_dir.join(subdir).is_dir());
        }

        let auth = layout.docker_dir.join("sites-runtime/auth");
        let auth_mode = || auth.symlink_metadata().unwrap().permissions().mode() & 0o7777;
        assert_eq!(auth_mode(), 0o700);
        for (initial, expected) in [(0o711, 0o711), (0o775, 0o700), (0o1711, 0o700)] {
            fs::set_permissions(&auth, fs::Permissions::from_mode(initial)).unwrap();
            layout
                .ensure_dirs()
                .expect("ensure_dirs on existing layout");
            assert_eq!(auth_mode(), expected, "initial mode {initial:o}");
        }

        assert!(layout.panel_dir.join("conf").is_dir());
        assert!(layout.panel_dir.join("data").is_dir());
        assert!(layout.panel_dir.join("cert").join("sites").is_dir());
        assert!(layout.panel_dir.join("logs").is_dir());
        assert!(layout.panel_dir.join("recovery").is_dir());
        assert!(layout.panel_dir.join("tmp").is_dir());

        let _ = fs::remove_dir_all(&base);
    }
}
