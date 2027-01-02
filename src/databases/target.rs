//! Pin saved SQL connections and verified container clients for a background job.
use super::{
    Connection, ProfileCreds, bindings,
    diagnostics::{self, Source},
    load_profile,
};
use crate::{
    catalog::{AppPackage, InstalledAppConfig},
    db::Database,
    ops,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    sync::Arc,
};
use tokio::sync::OwnedMutexGuard;

#[derive(Deserialize)]
pub(crate) struct ProfileTargetRequest {
    pub(crate) profile: String,
    pub(crate) expected: Connection,
    pub(crate) expected_created_at: Option<i64>,
}

impl ProfileTargetRequest {
    pub(crate) fn load(&self, state: &AppState) -> Result<ProfileCreds> {
        let p = load_profile(state, &self.profile)?;
        ensure!(
            self.expected == p.connection
                && self
                    .expected_created_at
                    .is_none_or(|created| created == p.created_at),
            "connection changed, refresh the profile list"
        );
        Ok(p)
    }
}

pub(crate) fn instance_name(db: &Database, id: i64) -> Result<Option<String>> {
    db.with_conn(|c| {
        let package = c
            .query_row(
                "SELECT package FROM app_installs
             WHERE id=?1 AND deployment='container'",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(package)
    })
}

pub(crate) fn instance_id(state: &AppState, id: i64) -> Result<String> {
    instance_name(&state.db, id)?.context("container installation not found")
}

pub(crate) fn instance_package(state: &AppState, package: &str, id: i64) -> Result<AppPackage> {
    let pkg = state.catalog.installed_package(package, "container", id)?;
    ensure!(
        pkg.capabilities.iter().any(|c| matches!(
            c.as_str(),
            "database.sql" | "database.redis" | "database.mongo"
        )),
        "select a managed database container"
    );
    Ok(pkg)
}

// Older settings may omit an install-only password. Read a single literal value
// from a private Compose file without interpreting shell syntax or interpolation.
fn project_secret(dir: &Path, key: &str) -> Result<String> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(
            crate::sites::defaults::pinned(&crate::sites::defaults::open_root(
                Path::new("/"),
                dir,
            )?)
            .join(".env"),
        )
        .context("database credentials unavailable")?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.uid() == 0 && meta.mode() & 0o077 == 0 && meta.nlink() == 1,
        "database credentials file must be private"
    );
    let mut data = String::new();
    file.take(65537).read_to_string(&mut data)?;
    ensure!(data.len() <= 65536, "database settings too large");
    let mut values = data
        .lines()
        .filter_map(|line| line.split_once('='))
        .filter_map(|(name, value)| (name == key).then_some(value));
    let value = values.next().context("missing database password")?;
    ensure!(values.next().is_none(), "ambiguous database password");
    Ok(value.to_owned())
}

pub(super) fn credentials(cfg: &InstalledAppConfig, client: &str) -> Result<ProfileCreds> {
    let (engine, mut username, field, key) = match client {
        "mongodb" => (
            "mongodb",
            "root",
            "root_password",
            "MONGO_INITDB_ROOT_PASSWORD",
        ),
        "mysql" => ("mysql", "root", "root_password", "MYSQL_ROOT_PASSWORD"),
        "mariadb" => ("mysql", "root", "root_password", "MARIADB_ROOT_PASSWORD"),
        "postgres" => ("postgres", "postgres", "root_password", "POSTGRES_PASSWORD"),
        "redis" => ("redis", "default", "password", "REDIS_PASSWORD"),
        _ => anyhow::bail!("unsupported database client"),
    };
    let mongo_user;
    if client == "mongodb" {
        mongo_user = project_secret(Path::new(&cfg.install_dir), "MONGO_INITDB_ROOT_USERNAME")?;
        username = &mongo_user;
    }
    let client = super::tools::Client::instance(cfg, client)?;
    let port = cfg
        .params
        .get("port")
        .context("missing published database port")?
        .parse()?;
    let connection = Connection {
        engine: engine.to_owned(),
        username: username.to_owned(),
        host: bindings::instance_host(&cfg.advanced)?,
        port,
    }
    .normalize()?;
    let password = match cfg.params.get(field).filter(|s| !s.is_empty()) {
        Some(secret) => secret.clone(),
        None => project_secret(Path::new(&cfg.install_dir), key)?,
    };
    ensure!(
        !password.is_empty() && !password.contains('\0'),
        "invalid database password"
    );
    Ok(ProfileCreds {
        client,
        connection,
        password,
        created_at: cfg.installed_at,
    })
}

fn config(state: &AppState, id: i64, pkg: &AppPackage) -> Result<InstalledAppConfig> {
    let cfg = state
        .catalog
        .load_installed_config(id)?
        .context("database instance removed")?;
    ensure!(
        cfg.id == pkg.id && cfg.deployment == "container",
        "database instance changed"
    );
    Ok(cfg)
}

pub(crate) fn sql_source(state: &AppState, id: i64, pkg: &AppPackage) -> Result<Source> {
    ensure!(
        pkg.capabilities.iter().any(|c| c == "database.sql")
            && diagnostics::instance_engine(pkg).is_some(),
        "select a supported SQL instance"
    );
    let view = pkg.inventory.as_ref().context("missing SQL inventory")?;
    let cfg = config(state, id, pkg)?;
    Ok(Source::Installed {
        profile: credentials(&cfg, &view.client)?,
        dir: cfg.install_dir.into(),
        sql_import: view.sql_import,
        sql_copy: view.sql_copy,
    })
}

pub(crate) fn redis_instance(
    state: &AppState,
    id: i64,
    pkg: &AppPackage,
) -> Result<(String, ProfileCreds)> {
    ensure!(
        pkg.capabilities.iter().any(|c| c == "database.redis"),
        "select a Redis instance"
    );
    let cfg = config(state, id, pkg)?;
    let profile = credentials(&cfg, "redis")?;
    Ok((cfg.instance_name, profile))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Target {
    Profile(ProfileTargetRequest),
    Instance(i64),
}

pub(crate) struct Pinned {
    pub name: String,
    pub source: Source,
    pub endpoint: OwnedMutexGuard<()>,
    packages: BTreeMap<String, Arc<OwnedMutexGuard<()>>>,
}

impl Target {
    pub(crate) fn resolve(&self, state: &AppState) -> Result<Source> {
        match self {
            Self::Profile(target) => {
                ensure!(
                    target.expected_created_at.is_some(),
                    "refresh the connection profile"
                );
                Ok(Source::Saved(target.load(state)?))
            }
            Self::Instance(id) => {
                let name = instance_id(state, *id)?;
                let pkg = instance_package(state, &name, *id)?;
                sql_source(state, *id, &pkg)
            }
        }
    }

    pub(crate) async fn pin(&self, state: &AppState) -> Result<Pinned> {
        self.reserve(state, None).await
    }

    // Two instances of the same package share its lifecycle lock. Each SQL
    // endpoint still gets an independent exclusive lock.
    pub(crate) async fn pin_after(&self, state: &AppState, other: &Pinned) -> Result<Pinned> {
        self.reserve(state, Some(other)).await
    }

    async fn reserve(&self, state: &AppState, other: Option<&Pinned>) -> Result<Pinned> {
        let mut packages = other.map(|p| p.packages.clone()).unwrap_or_default();
        let mut app_lock = |package: &str| -> Result<()> {
            if !packages.contains_key(package) {
                let guard = ops::try_lock_resource(&format!("app:{package}"))
                    .context("application is busy")?;
                packages.insert(package.to_owned(), Arc::new(guard));
            }
            Ok(())
        };
        let name = match self {
            Target::Profile(target) => target.profile.trim().to_owned(),
            Target::Instance(id) => {
                let package = instance_id(state, *id)?;
                app_lock(&package)?;
                format!("{package} #{id}")
            }
        };
        // Hold the broad lock only while pinning a saved profile. All long
        // work is serialized by server and (for container services) package.
        let _sql = if matches!(self, Target::Profile(_)) {
            Some(ops::try_lock_resource("database").context("database action in progress")?)
        } else {
            None
        };
        let source = self.resolve(state)?;
        // Lock the published endpoint even when the client uses the internal port.
        let connection = &source.profile().connection;
        let endpoint = bindings::exclusive(&connection.host, connection.port)?;
        if matches!(&source, Source::Saved(_)) {
            for package in bindings::local_packages(&state.db, connection)? {
                app_lock(&package)?;
            }
        }
        // Confirm this instance still owns the endpoint used for dependency checks.
        // The same pinned container ID is used by subsequent dumps and mutations.
        source.profile().check_instance_endpoint().await?;
        Ok(Pinned {
            name,
            source,
            endpoint,
            packages,
        })
    }
}
