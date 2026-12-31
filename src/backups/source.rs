//! Resolve the exact managed directory while holding the same locks as deployment.
use crate::{catalog, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::{path::PathBuf, sync::Arc};
use tokio::sync::OwnedMutexGuard;

pub(super) struct Source {
    pub(super) path: PathBuf,
    pub(super) website_id: i64,
    application: Option<Instance>,
    pub(super) cold_copy: bool,
    pub(super) project: Option<catalog::project_backup::Receipt>,
    _guards: Vec<OwnedMutexGuard<()>>,
}

#[derive(serde::Serialize)]
pub(super) struct AppActivity {
    install_id: i64,
    package: String,
    version: String,
    root: PathBuf,
    pub(super) active: Vec<String>,
}

#[derive(PartialEq)]
struct Instance {
    id: i64,
    package: String,
    deployment: String,
    version: String,
    installed_at: i64,
}

fn lookup(state: &AppState, name: &str) -> Result<Instance> {
    state.db.with_conn(|c| {
        c.query_row(
            "SELECT id,package,deployment,version,installed_at
             FROM app_installs WHERE name=?1",
            [name],
            |row| {
                Ok(Instance {
                    id: row.get(0)?,
                    package: row.get(1)?,
                    deployment: row.get(2)?,
                    version: row.get(3)?,
                    installed_at: row.get(4)?,
                })
            },
        )
        .optional()?
        .context("select a managed application instance")
    })
}

pub(super) async fn lock(state: &AppState, scope: &str, name: &str) -> Result<Arc<Source>> {
    let mut guards = Vec::new();
    let mut application = None;
    let mut cold_copy = false;
    let (base, path, website_id) = if scope == "website" {
        guards.push(crate::sites::apply::lock().await);
        website_path(state, name)?
    } else {
        ensure!(scope == "app", "unsupported directory backup");
        let (base, path, instance, offline) = application_path(state, name, &mut guards).await?;
        cold_copy = offline;
        application = Some(instance);
        (base, path, 0)
    };
    check_path(state, &base, &path)?;
    Ok(Arc::new(Source {
        path,
        website_id,
        application,
        cold_copy,
        project: None,
        _guards: guards,
    }))
}

fn check_path(state: &AppState, base: &std::path::Path, path: &std::path::Path) -> Result<()> {
    ensure!(
        path.starts_with(base) && path != base && path.file_name().is_some(),
        "object outside managed directory"
    );
    for dir in path
        .ancestors()
        .take_while(|d| *d != state.layout.root.as_path())
    {
        ensure!(!dir.is_symlink(), "backup directory cannot be a symlink");
    }
    Ok(())
}

/// The deployment worker already holds the app, checkout and Docker locks.
/// Reacquiring them here would deadlock the deployment.
pub(super) fn locked_container(
    state: &AppState,
    cfg: &catalog::InstalledAppConfig,
    project: Option<catalog::project_backup::Receipt>,
) -> Result<Arc<Source>> {
    let instance = lookup(state, &cfg.instance_name)?;
    ensure!(
        instance.id == cfg.install_id
            && instance.package == cfg.id
            && instance.version == cfg.version
            && instance.installed_at == cfg.installed_at
            && instance.deployment == "container",
        "installation changed before backup"
    );
    let base = state.layout.docker_dir.join("apps");
    let path = base.join(&cfg.instance_name);
    check_path(state, &base, &path)?;
    ensure!(
        path.parent() == Some(base.as_path()) && path.is_dir(),
        "invalid container project directory"
    );
    crate::ops::mounts::verify(
        &path.canonicalize()?,
        false,
        &[state.layout.backup_dir.canonicalize()?],
    )?;
    Ok(Arc::new(Source {
        path,
        website_id: 0,
        application: Some(instance),
        cold_copy: true,
        project,
        _guards: Vec::new(),
    }))
}

fn website_path(state: &AppState, name: &str) -> Result<(PathBuf, PathBuf, i64)> {
    let domain = crate::sites::nginx::normalize_site_domain(name)?;
    let site = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT id,site_type,spec_json FROM websites WHERE primary_domain=?1",
            [&domain],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?)
    })?;
    let (id, kind, raw) = site.context("website no longer exists")?;
    ensure!(
        kind != "proxy",
        "a proxy website has no managed document root"
    );
    let spec: Value = serde_json::from_str(&raw)?;
    let base = state.layout.sites_dir.clone();
    let path = crate::sites::nginx::resolve_docroot(
        spec["root"].as_str(),
        &base.join(crate::sites::nginx::site_folder(&domain)),
    )?;
    Ok((base, path, id))
}

impl Source {
    pub(super) fn install_id(&self) -> i64 {
        self.application.as_ref().map_or(0, |i| i.id)
    }

    pub(super) fn app_version(&self) -> &str {
        self.application.as_ref().map_or("", |i| i.version.as_str())
    }

    pub(super) fn check_app_restore(&self, id: i64, version: &str) -> Result<()> {
        let instance = self.application.as_ref().context("application missing")?;
        ensure!(
            instance.id == id && instance.version == version,
            "original application was replaced or upgraded"
        );
        Ok(())
    }

    pub(super) async fn require_idle(&self, state: &AppState, name: &str) -> Result<()> {
        if let Some(project) = &self.project {
            return project
                .verify_source(
                    state,
                    self.install_id(),
                    name,
                    &self.path,
                    &project.stopped_state,
                )
                .await;
        }
        if self.application.is_some() {
            let app = self.app_activity(state, name).await?;
            ensure!(
                app.active.is_empty(),
                "stop the application before copying or replacing its directory: {}",
                app.active.join(", ")
            );
        }
        Ok(())
    }

    pub(super) async fn app_activity(&self, state: &AppState, name: &str) -> Result<AppActivity> {
        let app = self.application.as_ref().context("application missing")?;
        let active = if app.deployment == "container" {
            crate::docker::active_app_members(name).await?
        } else {
            let units =
                state
                    .catalog
                    .service_units(&app.package, app.id, &app.deployment, &app.version)?;
            let mut found = false;
            let mut busy = Vec::new();
            for unit in &units {
                if let Some(status) = catalog::probe::unit_state(unit).await? {
                    found = true;
                    if status != "inactive" {
                        busy.push(unit.clone());
                    }
                }
            }
            ensure!(
                units.is_empty() || found,
                "cannot confirm application service state"
            );
            busy
        };
        Ok(AppActivity {
            install_id: app.id,
            package: app.package.clone(),
            version: app.version.clone(),
            root: self.path.clone(),
            active,
        })
    }

    // Replacing a tree also replaces any site rooted inside it. Check while
    // holding the site lock, before creating a safety copy or moving files.
    pub(super) fn check_site_restore(&self, state: &AppState, id: i64) -> Result<()> {
        ensure!(
            id > 0 && self.website_id == id,
            "original website was removed or replaced"
        );
        state.db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT primary_domain,spec_json FROM websites WHERE id<>?1 AND site_type IN ('static','php')",
            )?;
            let mut rows = stmt.query([self.website_id])?;
            while let Some(row) = rows.next()? {
                let domain: String = row.get(0)?;
                let spec: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
                let root = crate::sites::nginx::resolve_docroot(
                    spec["root"].as_str(),
                    &state
                        .layout
                        .sites_dir
                        .join(crate::sites::nginx::site_folder(&domain)),
                )?;
                ensure!(
                    !root.starts_with(&self.path) && !self.path.starts_with(&root),
                    "restore directory overlaps another website: {domain}"
                );
            }
            Ok(())
        })
    }
}

async fn application_path(
    state: &AppState,
    name: &str,
    guards: &mut Vec<OwnedMutexGuard<()>>,
) -> Result<(PathBuf, PathBuf, Instance, bool)> {
    ensure!(
        !name.starts_with('.')
            && !name.is_empty()
            && name.len() <= 128
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "invalid instance name"
    );
    let original = lookup(state, name)?;
    let package = &original.package;
    ensure!(catalog::valid_app_id(package), "invalid package");
    guards.push(ops::lock_resource(&format!("app:{package}")).await);
    let _catalog = catalog::checkout_lock().read().await;
    let manifest = state
        .catalog
        .installed_package(package, &original.deployment, original.id)?;
    guards.extend(catalog::instances::deployment_locks(Some(&manifest), false).await);
    ensure!(
        lookup(state, name)? == original,
        "application changed while waiting for backup locks"
    );
    // A raw data directory is not an online database dump. Database and cache
    // packages always receive a cold-copy marker for restore safety.
    let cold_copy = {
        manifest
            .capabilities
            .iter()
            .any(|cap| cap.starts_with("database."))
            || matches!(manifest.group.as_str(), "database" | "cache")
    };
    let (base, path) = if original.deployment == "container" {
        let base = state.layout.docker_dir.join("apps");
        let path = base.join(name);
        (base, path)
    } else {
        native_path(state.layout.server_dir.clone(), &original, &manifest)?
    };
    Ok((base, path, original, cold_copy))
}

fn native_path(
    server: PathBuf,
    instance: &Instance,
    manifest: &catalog::AppPackage,
) -> Result<(PathBuf, PathBuf)> {
    let actions = &manifest.actions;
    ensure!(
        actions.iter().any(|a| a.id == "install"),
        "missing installation metadata"
    );
    let mut path = server.join(&instance.package);
    if let Some(segment) = catalog::version_subdirectory(actions, &instance.version) {
        ensure!(
            catalog::valid_release_version(segment),
            "invalid installed version"
        );
        path.push(segment);
    }
    Ok((server, path))
}
