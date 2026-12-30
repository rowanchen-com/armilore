//! Pin saved SQL connections and native recipes for a background job.
use super::{
    Connection, ProfileCreds, bindings,
    diagnostics::{self, Source},
    load_profile,
};
use crate::{catalog::AppPackage, db::Database, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use rusqlite::OptionalExtension;
use serde::Deserialize;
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

pub(crate) fn native_name(db: &Database, id: i64) -> Result<Option<String>> {
    db.with_conn(|c| {
        let package = c
            .query_row(
                "SELECT package FROM app_installs
             WHERE id=?1 AND deployment='standalone'",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(package)
    })
}

fn native_id(state: &AppState, id: i64) -> Result<String> {
    native_name(&state.db, id)?.context("native installation not found")
}

pub(crate) fn native_package(state: &AppState, package: &str, id: i64) -> Result<AppPackage> {
    let pkg = state.catalog.installed_package(package, "standalone", id)?;
    ensure!(
        pkg.capabilities.iter().any(|c| c == "database.sql"),
        "not a native SQL instance"
    );
    Ok(pkg)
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
    _guards: Vec<OwnedMutexGuard<()>>,
}

fn app_lock(package: &str) -> Result<OwnedMutexGuard<()>> {
    ops::try_lock_resource(&format!("app:{package}")).context("application is busy")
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
                let name = native_id(state, *id)?;
                let pkg = native_package(state, &name, *id)?;
                let engine = diagnostics::native_engine(&pkg)
                    .context("recipe does not support diagnostics")?;
                let (dir, script) = crate::catalog::runner::app_paths(state, &pkg, Some(*id))
                    .map_err(anyhow::Error::msg)?;
                Ok(Source::Installed {
                    engine,
                    dir,
                    script,
                    root: state.layout.root.clone(),
                    sql_import: pkg.inventory.as_ref().is_some_and(|i| i.sql_import),
                    sql_copy: pkg.inventory.as_ref().is_some_and(|i| i.sql_copy),
                })
            }
        }
    }

    pub(crate) async fn pin(&self, state: &AppState) -> Result<Pinned> {
        let mut guards = Vec::new();
        let name = match self {
            Target::Profile(target) => target.profile.trim().to_owned(),
            Target::Instance(id) => {
                let package = native_id(state, *id)?;
                guards.push(app_lock(&package)?);
                format!("{package} #{id}")
            }
        };
        // Hold the broad lock only while pinning a saved profile. All long
        // work is serialized by server and (for native services) package.
        let _sql = if matches!(self, Target::Profile(_)) {
            Some(ops::try_lock_resource("database").context("database action in progress")?)
        } else {
            None
        };
        let source = self.resolve(state)?;
        let (host, port) = source.maintenance_endpoint().await?;
        let endpoint = bindings::exclusive(host, port)?;
        if matches!(&source, Source::Saved(_)) && bindings::loopback(host) {
            for package in bindings::local_packages(&state.db, port)? {
                guards.push(app_lock(&package)?);
            }
        }
        Ok(Pinned {
            name,
            source,
            endpoint,
            _guards: guards,
        })
    }
}
