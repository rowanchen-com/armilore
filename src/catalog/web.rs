//! Project installed Compose web servers into the website renderer.
//! Never infer the configuration dialect from an application name or category.
use super::deployment::container;
use super::{
    ConfigCheck, ContainerAdvancedConfig, RawManifest, valid_app_id, valid_release_version,
    workbench,
};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use std::{
    collections::BTreeMap,
    fs::OpenOptions,
    io::ErrorKind,
    net::IpAddr,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Listeners {
    pub http_port: u16,
    pub https_port: u16,
    pub bind_host: IpAddr,
}

impl Default for Listeners {
    fn default() -> Self {
        Self {
            http_port: 80,
            https_port: 443,
            bind_host: [0; 4].into(),
        }
    }
}

impl Listeners {
    pub(crate) fn overlaps(self, other: Self) -> bool {
        self.bind_host == other.bind_host
            || self.bind_host.is_unspecified()
            || other.bind_host.is_unspecified()
    }

    fn resolve(
        params: &BTreeMap<String, String>,
        advanced: &ContainerAdvancedConfig,
    ) -> Result<Self> {
        let port = |key: &str, fallback| -> Result<u16> {
            let Some(value) = params.get(key) else {
                return Ok(fallback);
            };
            value
                .parse::<u16>()
                .ok()
                .filter(|n| *n > 0)
                .with_context(|| format!("invalid {key}"))
        };
        let http_port = port("http_port", 80)?;
        let https_port = port("https_port", 443)?;
        ensure!(
            http_port != https_port,
            "HTTP and HTTPS require different ports"
        );
        let address = if advanced.allow_port && !advanced.specify_ip.trim().is_empty() {
            advanced.specify_ip.trim()
        } else {
            params.get("bind").map(String::as_str).unwrap_or("0.0.0.0")
        };
        Ok(Self {
            http_port,
            https_port,
            bind_host: address.parse().context("invalid web listener address")?,
        })
    }
}

const PROTECTED_DIRS: &[&str] = &[
    "/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/proc", "/root", "/run", "/sbin", "/sys",
    "/usr", "/tmp", "/var/lib", "/var/log", "/var/run",
];

fn site_dir(state: &AppState, raw: Option<&str>) -> Result<PathBuf> {
    let layout = &state.layout;
    let path = match raw {
        None | Some("${ARMILORE_ROOT}/sites") => layout.sites_dir.clone(),
        Some(value) => {
            let path = Path::new(value);
            ensure!(
                path.is_absolute()
                    && value.bytes().all(
                        |b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'-' | b'_')
                    )
                    && value
                        .split('/')
                        .skip(1)
                        .all(|s| !matches!(s, "" | "." | "..")),
                "unsafe website directory"
            );
            path.to_owned()
        }
    };
    if path != layout.sites_dir {
        ensure!(
            !layout.root.starts_with(&path)
                && !path.starts_with(layout.root.join("panel"))
                && !path.starts_with(&layout.docker_dir)
                && !path.starts_with(&layout.backup_dir)
                && !PROTECTED_DIRS
                    .iter()
                    .any(|dir| path.starts_with(dir) || Path::new(dir).starts_with(&path)),
            "unsafe website directory"
        );
    }
    // Pin each existing parent. Checking the leaf alone follows intermediate
    // symlinks, including when a missing directory will be created on install.
    let open = |p: &Path| {
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
            .open(p)
    };
    let mut parent = open(Path::new("/"))?;
    for component in path.strip_prefix("/")?.components() {
        let next = PathBuf::from(format!("/proc/self/fd/{}", parent.as_raw_fd())).join(component);
        match open(&next) {
            Ok(dir) => parent = dir,
            Err(error) if error.kind() == ErrorKind::NotFound => break,
            Err(error) => {
                return Err(error).context("website directory cannot contain symlinks or files");
            }
        }
    }
    Ok(path)
}

pub(crate) fn is_server(capabilities: &[String]) -> bool {
    capabilities
        .iter()
        .any(|c| matches!(c.as_str(), "web.nginx" | "web.openresty"))
}

/// Validate the explicit web server capability before comparing its contract
/// with a management update. A package name, tuning form, or file name never
/// grants website-provider behavior by itself.
pub(super) fn validate_capabilities(raw: &RawManifest) -> Result<()> {
    if !is_server(&raw.capabilities) {
        return Ok(());
    }
    let wb = raw
        .workbench
        .as_ref()
        .context("missing web container workbench")?;
    ensure!(
        raw.deployment == "container"
            && wb.config_check == Some(ConfigCheck::TestReload)
            && wb.config_path
                == "${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/conf/nginx.conf"
            && wb
                .log_path
                .starts_with("${ARMILORE_ROOT}/docker/apps/${ARMILORE_INSTANCE_NAME}/logs/"),
        "web servers require test-reload and instance-local configuration and logs"
    );
    Ok(())
}

pub(crate) struct Provider {
    pub id: i64,
    pub package: String,
    pub name: String,
    pub version: String,
    pub config: PathBuf,
    pub logs: PathBuf,
    pub container_name: String,
    pub instance_name: String,
    pub capabilities: Vec<String>,
    pub listeners: Listeners,
    pub site_dir: PathBuf,
}

struct Installed {
    id: i64,
    package: String,
    version: String,
    instance: String,
    advanced: String,
    digest: String,
    params: BTreeMap<String, String>,
}

impl Installed {
    fn resolve(&self, state: &AppState) -> Result<Option<Provider>> {
        let package = &self.package;
        ensure!(
            valid_app_id(package) && package != "shared",
            "invalid web server package"
        );
        let manifest = state.catalog.archived_metadata(package, &self.digest)?;
        let raw = &manifest.raw;
        if !is_server(&raw.capabilities) {
            return Ok(None);
        }
        ensure!(
            raw.deployment == "container" && crate::docker::project_name(&self.instance),
            "invalid web container"
        );
        let wb = raw
            .workbench
            .as_ref()
            .context("missing web server workbench")?;
        ensure!(
            self.version.is_empty() || valid_release_version(&self.version),
            "invalid server version"
        );
        let (config, _, log) = workbench::resolve_paths(state, &self.instance, &self.version, wb)?;
        let logs = log
            .parent()
            .context("missing web log directory")?
            .to_owned();
        let advanced = serde_json::from_str(&self.advanced)?;
        let container_name = container::name(&self.instance, &advanced);
        ensure!(
            crate::docker::valid_name(&container_name),
            "invalid web container"
        );
        Ok(Some(Provider {
            id: self.id,
            package: package.clone(),
            name: raw.name.clone(),
            version: self.version.clone(),
            config,
            logs,
            container_name,
            instance_name: self.instance.clone(),
            capabilities: raw.capabilities.clone(),
            listeners: Listeners::resolve(&self.params, &advanced)?,
            site_dir: site_dir(state, self.params.get("site_dir").map(String::as_str))?,
        }))
    }
}

pub(crate) fn providers(
    state: &AppState,
    package: Option<&str>,
    install: Option<i64>,
) -> Result<Vec<Provider>> {
    // Load the installation receipt and its exact archive key in one read.
    // Never copy other applications' secrets into the website inventory.
    let rows = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, package, version, name, advanced_json, bundle_digest,
                    json_extract(params_json,'$.http_port'), json_extract(params_json,'$.https_port'),
                    json_extract(params_json,'$.bind'), json_extract(params_json,'$.site_dir')
             FROM app_installs
             WHERE deployment='container' AND (?1 IS NULL OR package=?1) AND (?2 IS NULL OR id=?2)
             ORDER BY id",
        )?;
        let rows = stmt.query_map(rusqlite::params![package, install], |row| {
            let mut params = BTreeMap::new();
            for (index, key) in ["http_port", "https_port", "bind", "site_dir"].iter().enumerate() {
                if let Some(value) = row.get::<_, Option<String>>(index + 6)? {
                    params.insert((*key).to_owned(), value);
                }
            }
            Ok(Installed {
                id: row.get(0)?,
                package: row.get(1)?,
                version: row.get(2)?,
                instance: row.get(3)?,
                advanced: row.get(4)?,
                digest: row.get(5)?,
                params,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut result = Vec::new();
    for row in rows {
        match row.resolve(state) {
            Ok(Some(provider)) => result.push(provider),
            Ok(None) => {}
            Err(error) if package.is_some() || install.is_some() => return Err(error),
            // A missing archive may hide a configured mount. Falling back to
            // root/sites here could point a restore at an unrelated directory.
            Err(error) if row.params.contains_key("site_dir") => return Err(error),
            Err(error) => tracing::debug!("ignoring unavailable manifest {}: {error}", row.package),
        }
    }
    Ok(result)
}

// FastCGI mounts the same absolute directory as the engine. Existing installations
// without a recorded mount were pinned to the original panel sites directory.
fn runtime_site_dirs(state: &AppState) -> Result<Vec<PathBuf>> {
    use super::instances::snapshots;
    let names = state.db.with_conn(|db| {
        let mut stmt = db.prepare(
            "SELECT name FROM app_installs WHERE deployment='container' AND fastcgi_socket<>''",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    names
        .into_iter()
        .map(|name| {
            let path = snapshots::instance_dir(state, &name)?.join(".env");
            let bytes = snapshots::read_file(&path, 256 * 1024)?;
            let env = std::str::from_utf8(&bytes)?;
            let mut dirs = env
                .lines()
                .filter_map(|line| line.trim().strip_prefix("ARMILORE_SITES_DIR="))
                .map(|s| s.trim().trim_matches(['\'', '"']));
            let dir = dirs.next();
            ensure!(
                dirs.next().is_none(),
                "ambiguous website directory in runtime settings"
            );
            site_dir(state, dir)
        })
        .collect()
}

pub(crate) fn shared_site_dir(state: &AppState) -> Result<PathBuf> {
    let mut mounts = providers(state, None, None)?
        .into_iter()
        .map(|engine| engine.site_dir)
        .chain(runtime_site_dirs(state)?);
    let Some(dir) = mounts.next() else {
        return site_dir(state, None);
    };
    ensure!(
        mounts.all(|entry| entry == dir),
        "web engines and FastCGI runtimes must share the same website directory"
    );
    Ok(dir)
}

/// Check both before enqueueing and under the runner's site/deployment locks.
/// A vhost may contain hand-written listeners. Never silently rebind live sites.
pub(crate) fn check_settings(
    state: &AppState,
    install_id: Option<i64>,
    params: &BTreeMap<String, String>,
    advanced: &ContainerAdvancedConfig,
) -> Result<()> {
    let next = Listeners::resolve(params, advanced)?;
    let dir = site_dir(state, params.get("site_dir").map(String::as_str))?;
    if dir != state.layout.sites_dir {
        let mut protected: Vec<_> = PROTECTED_DIRS.iter().map(PathBuf::from).collect();
        protected.extend([
            state.layout.root.join("panel"),
            state.layout.backup_dir.clone(),
            state.layout.docker_dir.clone(),
        ]);
        crate::ops::mounts::verify(&dir, true, &protected)?;
    }
    let engines = providers(state, None, None)?;
    if let Some(id) = install_id {
        let current = engines
            .iter()
            .find(|e| e.id == id)
            .context("cannot verify web engine settings")?;
        if current.listeners != next {
            let count: i64 = state.db.with_conn(|db| Ok(db.query_row(
                "SELECT COUNT(*) FROM websites WHERE json_extract(spec_json,'$.provider_install_id')=?1 AND site_type!='stream'",
                [id], |r| r.get(0)
            )?))?;
            ensure!(
                count == 0,
                "HTTP/HTTPS ports or bind address would affect {count} websites. Move the websites before changing listeners."
            );
        }
    }
    ensure!(
        engines.iter().all(|e| e.site_dir == dir)
            && runtime_site_dirs(state)?.iter().all(|other| other == &dir),
        "web engines and FastCGI runtimes must share the same website directory"
    );
    for port in crate::firewall::panel_ports(state)? {
        ensure!(
            port != next.http_port && port != next.https_port,
            "port {port} belongs to the panel"
        );
    }
    Ok(())
}
