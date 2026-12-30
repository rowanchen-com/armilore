//! Runs a catalog action as a background task: `bash run.sh <action>` in the package
//! directory, with the prepared `ARG_*` environment, optional `ARMILORE_*` container
//! overrides, and password stdin, a bounded timeout and at most 512 KiB of combined
//! output. Application scripts execute only on a Linux host with full host access.

mod process;
pub(crate) mod queue;
use crate::catalog::actions::PreparedAction;
use crate::catalog::{ActionSpec, AppPackage, ContainerAdvancedConfig};
use crate::state::AppState;
use anyhow::Result;
use jiff::Timestamp;
use process::execute_action;
pub(crate) use process::reported_recovery;
use rusqlite::params;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

pub struct Installation {
    pub instance_name: String,
    pub params: BTreeMap<String, String>,
    pub advanced: ContainerAdvancedConfig,
    pub compose_yaml: String,
    pub pin_home: bool,
}

/// Changes to a single installed instance after a verified package operation.
pub enum PostRunState {
    Install(Installation),
    Reconfigure {
        install_id: i64,
        revision: String,
        web_ui: Option<String>,
        params: BTreeMap<String, String>,
        advanced: ContainerAdvancedConfig,
        compose_yaml: String,
    },
    Upgrade {
        install_id: i64,
        backup_revision: Option<String>,
    },
    Rebuild {
        install_id: i64,
        revision: String,
        pull: bool,
    },
    Rollback {
        install_id: i64,
        keep_stopped: bool,
        revision: String,
    },
    ServiceStatus {
        install_id: i64,
        status: String,
    },
    Uninstall {
        install_id: i64,
        purge_snapshot_revision: Option<String>,
    },
    NoChange {
        install_id: i64,
    },
}

/// A queued action, plus the caller recorded in its final audit row.
pub struct Run {
    pub task_id: i64,
    pub checkout_revision: u64,
    pub package: AppPackage,
    pub action: ActionSpec,
    pub prepared: PreparedAction,
    /// Additional `ARMILORE_*` environment variables (container resource limits, delete flags, etc.).
    pub extra_env: BTreeMap<String, String>,
    /// Optional user-edited `docker-compose.yml` written to a temp file for `run.sh`.
    pub compose_override: Option<String>,
    pub post_state: PostRunState,
    /// Audit target; empty means the package id.
    pub target: String,
    pub actor: String,
    pub operator_id: Option<i64>,
    pub ip: String,
}

/// The package directory and its `run.sh`, canonicalized and confined to the catalog
/// directory.
pub fn app_paths(
    state: &AppState,
    package: &AppPackage,
    install_id: Option<i64>,
) -> Result<(PathBuf, PathBuf), String> {
    let source = if let Some(id) = install_id {
        state
            .catalog
            .management_dir(&package.id, id)
            .map_err(|e| e.to_string())?
    } else {
        state.catalog.catalog_dir().join(&package.id)
    };
    if source.is_symlink() {
        return Err("application directory cannot be a link".into());
    }
    let dir = source
        .canonicalize()
        .map_err(|e| format!("package directory unavailable: {e}"))?;
    let script = dir
        .join("run.sh")
        .canonicalize()
        .map_err(|err| format!("run.sh unavailable: {err}"))?;
    if !script.starts_with(&dir) || !script.is_file() || dir.join("run.sh").is_symlink() {
        return Err("run.sh is not a regular file inside the package directory".into());
    }
    Ok((dir, script))
}

/// Runs the action in the background. When it ends, stores the install/service state, then
/// the task result, then an audit row, in that order: clients poll `/tasks` and then read
/// `/apps`, so a success must never be visible while `installed` still has the previous value.
pub fn spawn(state: AppState, run: Run) {
    tokio::spawn(async move {
        let Run {
            task_id,
            checkout_revision,
            package,
            action,
            mut prepared,
            extra_env,
            compose_override,
            post_state,
            target,
            actor,
            operator_id,
            ip,
        } = run;
        prepared.env.extend(extra_env);
        let native_sql = package.deployment != "container"
            && package.capabilities.iter().any(|c| c == "database.sql");
        let dropping = native_sql && action.id == "drop";
        let account = native_sql && prepared.env.contains_key("ARG_USER");
        // Pin an archive through restore, including the recipe's checksum read.
        // Retention, local release and DROP take the same lock before the app.
        let _backup = if dropping || (native_sql && prepared.archive_revision.is_some()) {
            Some(crate::ops::lock_resource("backup").await)
        } else {
            None
        };
        // A provider cannot disappear between validating a dependency and
        // recording its new consumer. Acquire packages in a consistent order.
        let mut packages = vec![package.id.as_str()];
        if matches!(
            &post_state,
            PostRunState::Install(_) | PostRunState::Upgrade { .. }
        ) {
            packages.extend(
                package
                    .requires
                    .iter()
                    .map(String::as_str)
                    .filter(|id| *id != "docker"),
            );
            packages.sort_unstable();
            packages.dedup();
        }
        let mut _locks = Vec::with_capacity(packages.len());
        for id in packages {
            _locks.push(crate::ops::lock_resource(&format!("app:{id}")).await);
        }
        let checkout = super::checkout_lock().read().await;
        let _deployment = super::instances::deployment_locks(Some(&package), dropping).await;
        let _database = if account || dropping {
            Some(crate::ops::lock_resource("database").await)
        } else {
            None
        };
        let _schedules = if dropping || matches!(&post_state, PostRunState::Uninstall { .. }) {
            Some(crate::ops::lock_resource("schedules").await)
        } else {
            None
        };
        let instance = match &post_state {
            PostRunState::Install(_) => None,
            PostRunState::Upgrade { install_id, .. }
            | PostRunState::Reconfigure { install_id, .. }
            | PostRunState::Rebuild { install_id, .. }
            | PostRunState::Rollback { install_id, .. }
            | PostRunState::ServiceStatus { install_id, .. }
            | PostRunState::Uninstall { install_id, .. }
            | PostRunState::NoChange { install_id } => Some(*install_id),
        };
        let source_instance = if matches!(&post_state, PostRunState::Upgrade { .. }) {
            None
        } else {
            instance
        };
        let mut rebuild = None;
        let mut upgrade_backup = None;
        let mut backup_record = None;
        let mut backup_note = String::new();
        let mut cleanup = None;
        let paths = async {
            // The HTTP request released its read lock before waiting for the
            // app lock. Never run a newer script with the previous form schema.
            anyhow::ensure!(
                *checkout == checkout_revision || source_instance.is_some(),
                "application catalog changed, reopen the action"
            );
            // Install checked the runtime before reserving the task. Recheck
            // installed dependencies under the deployment locks in both paths.
            if matches!(&post_state, PostRunState::Upgrade { .. }) {
                check_runtime(&package).await?;
            }
            if matches!(&post_state, PostRunState::Install(_) | PostRunState::Upgrade { .. }) {
                validate_dependencies(&state, &package)?;
            }
            queue::verify_target(
                &state.db,
                task_id,
                &package.id,
                &target,
                instance,
                operator_id,
            )?;
            if action.id == "pool-remove"
                && package.capabilities.iter().any(|cap| cap == "runtime.fastcgi")
                && let (Some(install_id), Some(pool)) = (instance, prepared.env.get("ARG_POOL"))
            {
                crate::catalog::fastcgi::ensure_pool_unused(&state, install_id, pool)?;
            }
            if (account || dropping) && let Some(id) = instance {
                let linked = crate::databases::bindings::Bindings::for_instance(&state.db, id)?;
                if let Some(user) = prepared.env.get("ARG_USER") {
                    anyhow::ensure!(!linked.accounts.contains(user), "account used by a saved database connection");
                }
                if dropping {
                    let name = prepared.env.get("ARG_DATABASE").ok_or_else(|| anyhow::anyhow!("missing database name"))?;
                    anyhow::ensure!(!linked.databases.iter().any(|n|n.eq_ignore_ascii_case(name)), "database is linked to a website or scheduled backup");
                }
            }
            if let Some(revision) = prepared.archive_revision.as_deref() {
                let name = prepared
                    .env
                    .get("ARG_ARCHIVE")
                    .ok_or_else(|| anyhow::anyhow!("missing restore archive"))?;
                let id = instance.ok_or_else(|| anyhow::anyhow!("missing restore instance"))?;
                super::archives::verify(&package, &state.layout.backup_dir, id, name, revision)?;
            }
            if let PostRunState::Uninstall {
                install_id,
                purge_snapshot_revision,
            } = &post_state
            {
                let install_id = *install_id;
                let catalog = state.catalog.clone();
                let cfg = tokio::task::spawn_blocking(move || {
                    let cfg = catalog.load_installed_config(install_id)?
                        .ok_or_else(|| anyhow::anyhow!("missing instance"))?;
                    catalog.check_instance_removal(&cfg)?;
                    Ok::<_, anyhow::Error>(cfg)
                }).await??;
                if let Some(revision) = purge_snapshot_revision.clone() {
                    let copy = state.clone();
                    cleanup = Some(
                        tokio::task::spawn_blocking(move || {
                            super::instances::snapshots::library::Cleanup::prepare(
                                &copy, cfg, revision,
                            )
                        })
                        .await??,
                    );
                }
            }
            if super::web::is_server(&package.capabilities)
                && matches!(
                    action.id.as_str(),
                    "reload" | "restart" | "start" | "upgrade" | "test"
                )
            {
                crate::sites::apply::check_provider_sites(&state, &package.id, &package.deployment)
                    .await?;
            }
            if !package.is_container() {
                super::workbench::verify_extensions(
                    &state,
                    &package.id,
                    source_instance,
                    &action.id,
                    &prepared,
                    super::workbench::ExtensionCheck::Before,
                )
                .await?;
            }
            let mut resolved = resolve_execution(&state, &package, source_instance).await?;
            use super::instances::snapshots::{self, Origin};
            match &post_state {
                PostRunState::Rebuild { install_id, revision, pull } => {
                    let plan = super::rebuild::verify(&state, *install_id, revision, *pull).await?;
                    prepared.env.insert("ARMILORE_REBUILD_CONTAINER".into(), plan.container_id.as_deref().unwrap_or("absent").to_owned());
                    prepared.env.insert("ARMILORE_REBUILD_TAG".into(), plan.tag.clone());
                    prepared.env.insert("ARMILORE_REBUILD_STATE".into(), plan.state.clone());
                    prepared.env.insert("ARMILORE_PULL_IMAGE".into(), if *pull { "1" } else { "0" }.into());
                    rebuild = Some((plan, *pull));
                }
                PostRunState::Rollback { install_id, revision, keep_stopped } => {
                    let plan = super::rollback::verify(&state, *install_id, revision, *keep_stopped).await?;
                    if *keep_stopped && let Some(record) = plan.backup_record {
                        crate::backups::bind_upgrade_archive(&state, record, *install_id, task_id).await?;
                    }
                    prepared.env.insert("ARMILORE_ROLLBACK_STOPPED".into(), if *keep_stopped { "1" } else { "0" }.into());
                    resolved.0 = plan.runner;
                    prepared.env.insert("ARMILORE_ROLLBACK_NAME".into(), plan.container);
                    prepared.env.insert("ARMILORE_ROLLBACK_TAG".into(), plan.tag);
                    prepared.env.insert("ARMILORE_ROLLBACK_IMAGE".into(), plan.image_id);
                }
                PostRunState::Upgrade { install_id, backup_revision: Some(revision), .. } => {
                    let plan = super::project_backup::review(&state, *install_id).await?;
                    anyhow::ensure!(plan.revision == *revision && resolved.1.as_ref() == Some(&plan.recipe),
                        "application or recipe changed; review the upgrade backup again");
                    upgrade_backup = Some(plan);
                }
                PostRunState::Upgrade { install_id, .. } if package.is_container() => {
                    let copy = state.clone();
                    let id = *install_id;
                    tokio::task::spawn_blocking(move || {
                        let cfg = snapshots::config(&copy, id)?;
                        let view = snapshots::compose_view(&copy, &cfg)?;
                        anyhow::ensure!(view.external.is_none(), "Compose changed outside the panel. Review and save it in the instance settings before upgrading.");
                        Ok::<_, anyhow::Error>(())
                    }).await??;
                }
                _ => {}
            }
            let capture = match &post_state {
                PostRunState::Upgrade { install_id, .. }
                    if prepared
                        .env
                        .get("ARMILORE_BACKUP")
                        .is_some_and(|v| v == "1") =>
                {
                    Some((*install_id, Origin::Upgrade, None))
                }
                PostRunState::Reconfigure {
                    install_id,
                    revision,
                    ..
                } => Some((*install_id, Origin::Reconfigure, Some(revision.clone()))),
                _ => None,
            };
            if let Some((id, origin, revision)) = capture {
                let copy = state.clone();
                let dir = tokio::task::spawn_blocking(move || {
                    snapshots::capture(&copy, id, origin, Some(task_id), revision.as_deref())
                })
                .await??;
                backup_note = format!("[backup] {}\n", dir.display());
            }
            // All input, recipe and dependency checks must finish before stopping the service.
            if let Some(plan) = &mut upgrade_backup {
                let record = plan.capture(&state, task_id, &mut prepared).await?;
                backup_record = Some(record);
                backup_note.push_str(&format!("[backup ready] #{record}\n"));
            }
            Ok::<_, anyhow::Error>(resolved)
        }
        .await;
        // The runner, probe and workbench now use one immutable directory.
        // A long rebuild of a retired version must not hold up catalog sync.
        drop(checkout);
        let (mut status, mut output) = match &paths {
            Err(err) => {
                let status = if err.is::<crate::tasks::Cancelled>() {
                    "cancelled"
                } else {
                    "failed"
                };
                (status.to_owned(), format!("[armilore] {err:#}"))
            }
            Ok((dir, _)) => {
                execute_action(
                    &state,
                    task_id,
                    &package,
                    &action,
                    &prepared,
                    compose_override.as_deref(),
                    dir,
                )
                .await
            }
        };
        if status != "success"
            && status != "interrupted"
            && let Some(plan) = &upgrade_backup
        {
            let stopped = reported_recovery(&action.id, &output, &status) == Some("stopped");
            match plan.recover(&state, stopped).await {
                Ok(true) => {
                    if let Err(error) = plan.observed(&state, "running") {
                        tracing::warn!("resume observation for task {task_id}: {error}");
                    }
                    output.push_str("\n[rollback] restored\n");
                }
                Ok(_) => {}
                Err(err) => {
                    status = "interrupted".into();
                    output.push_str(&format!("\n[rollback] failed\n[armilore] {err:#}\n"));
                }
            }
        }
        if status == "success"
            && !package.is_container()
            && let Err(err) = super::workbench::verify_extensions(
                &state,
                &package.id,
                source_instance,
                &action.id,
                &prepared,
                super::workbench::ExtensionCheck::After,
            )
            .await
        {
            status = "failed".into();
            output.push_str(&format!("\n[armilore] {err}\n"));
        }
        if status == "success"
            && let Ok((dir, bundle)) = paths
        {
            let expected = match &post_state {
                PostRunState::Install(_)
                | PostRunState::Upgrade { .. }
                | PostRunState::Reconfigure { .. } => package.lifecycle.verify.as_str(),
                PostRunState::Rollback {
                    keep_stopped: true, ..
                } => "stopped",
                PostRunState::Rebuild { .. } | PostRunState::Rollback { .. } => "running",
                PostRunState::ServiceStatus { status, .. } => status,
                PostRunState::Uninstall { .. } => "absent",
                PostRunState::NoChange { .. } => "",
            };
            let verify_release = package.deployment == "standalone"
                && matches!(
                    &post_state,
                    PostRunState::Install(_) | PostRunState::Upgrade { .. }
                );
            let wanted = if verify_release {
                Some(prepared.selected_version.as_str())
            } else if package.is_container() {
                match &post_state {
                    PostRunState::Rebuild { .. } => prepared.env.get("ARMILORE_REBUILD_TAG"),
                    PostRunState::Rollback { .. } => prepared.env.get("ARMILORE_ROLLBACK_TAG"),
                    PostRunState::Install(_)
                    | PostRunState::Upgrade { .. }
                    | PostRunState::Reconfigure { .. } => prepared.env.get("ARG_TAG"),
                    _ => None,
                }
                .map(String::as_str)
            } else {
                None
            };
            let mut observed = "unknown".to_owned();
            let mut actual_version = String::new();
            if !expected.is_empty() {
                let container = prepared
                    .env
                    .get("ARMILORE_ROLLBACK_NAME")
                    .or_else(|| prepared.env.get("ARMILORE_CONTAINER_NAME"))
                    .map(String::as_str)
                    .unwrap_or_default();
                let mut detail = String::new();
                for attempt in 0..3 {
                    if attempt > 0 {
                        tokio::time::sleep(Duration::from_millis(750)).await;
                    }
                    match super::probe::detect(
                        &state.layout.root,
                        &dir,
                        &prepared.selected_version,
                        &target,
                        container,
                    )
                    .await
                    {
                        Ok((value, version)) => {
                            observed = value;
                            actual_version = version;
                            detail = observed.clone();
                            if meets_expectation(expected, &observed)
                                && wanted.is_none_or(|tag| !tag.is_empty() && actual_version == tag)
                            {
                                break;
                            }
                        }
                        Err(err) => {
                            observed = "unknown".to_owned();
                            actual_version.clear();
                            detail = err.to_string();
                        }
                    }
                }
                output.push_str(&format!(
                    "\n[verify] {target}: expected {expected}, observed {detail}\n"
                ));
                if let Some(wanted) = wanted {
                    output.push_str(&format!(
                        "[verify] expected {wanted}, observed {}\n",
                        if actual_version.is_empty() {
                            "unknown"
                        } else {
                            actual_version.as_str()
                        }
                    ));
                    if actual_version.is_empty() || actual_version != wanted {
                        observed = "unknown".into();
                        status = "failed".into();
                    }
                }
                if !meets_expectation(expected, &observed) {
                    status = "failed".into();
                }
            }
            // Retain an instance whose installer ran even when readiness fails. It must be
            // possible to inspect, repair and uninstall it without rerunning the installer.
            let version = prepared.selected_version.as_str();
            let mut replaced_image = false;
            if status == "success"
                && let Some((plan, pull)) = &rebuild
            {
                match super::rebuild::check_result(&target, plan, *pull).await {
                    Ok(changed) => {
                        replaced_image = changed;
                        if changed {
                            output.push_str("\n[verify] Image changed. Retaining the prior deployment for rollback.\n");
                        }
                    }
                    Err(err) => {
                        output.push_str(&format!("\n[verify] {err:#}\n"));
                        status = "failed".into();
                        observed = "unknown".into();
                    }
                }
            }
            let mut archive_revision = None;
            if package.is_container()
                && status == "success"
                && (replaced_image
                    || matches!(
                        &post_state,
                        PostRunState::Upgrade { .. }
                            | PostRunState::Rollback { .. }
                            | PostRunState::Reconfigure { .. }
                    ))
                && let Some(id) = instance
            {
                let copy = state.clone();
                match tokio::task::spawn_blocking(move || {
                    let cfg = super::instances::snapshots::config(&copy, id)?;
                    super::rollback::receipt(&copy, &cfg)
                }).await {
                    Ok(Ok(revision)) => archive_revision = Some(revision),
                    _ => output.push_str("\n[warning] No verifiable previous image and configuration. Deployment rollback is unavailable.\n"),
                }
            }
            let saved = state.catalog.commit_action(
                &package,
                &target,
                &action.id,
                post_state,
                super::deployment::Observation {
                    version,
                    archive_revision,
                    backup_record,
                    state: &observed,
                    verified: status == "success",
                    tag: prepared.env.get("ARG_TAG").map(String::as_str),
                    build_method: prepared.env.get("ARG_BUILD").map(String::as_str),
                    build_profile: prepared.env.get("ARG_PROFILE").map(String::as_str),
                    bundle: bundle.as_deref(),
                },
            );
            if matches!(&saved, Ok(true)) {
                output.push_str("\n[armilore] Dashboard is full. Installed without pinning.\n");
            }
            if let Err(err) = saved {
                tracing::error!("persist app state for {}: {err}", package.id);
                status = "failed".into();
                output.push_str("\n[armilore] Script finished but recording the new state failed. Check the host before retrying.\n");
            }
        }
        // Only remove the reviewed history after both the absence probe and the
        // database transaction succeeded. A failed cleanup never retries uninstall.
        if status == "success"
            && let Some(plan) = cleanup
        {
            let copy = state.clone();
            let result = tokio::task::spawn_blocking(move || plan.finish(&copy))
                .await
                .map_err(anyhow::Error::from)
                .and_then(|v| v);
            match result {
                Ok(count) => output.push_str(&format!(
                    "\n[backup] Removed {count} configuration snapshots.\n"
                )),
                Err(err) => {
                    status = "failed".into();
                    output.push_str(&format!("\n[backup] Uninstalled. Snapshot cleanup incomplete. Review configuration history in Backups. {err:#}\n"));
                }
            }
            state
                .db
                .log_operation("app", "snapshot_cleanup", &target, &actor, &ip, &status);
        }
        if !backup_note.is_empty() {
            output.insert_str(0, &backup_note);
        }
        let done = Timestamp::now().as_second();
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status = ?1, output = ?2, finished_at = ?3 WHERE id = ?4 AND status='running'",
                params![status, output, done, task_id],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize task {task_id}: {err}");
        }
        state.db.log_operation(
            "task",
            &action.id,
            if target.is_empty() {
                &package.id
            } else {
                &target
            },
            &actor,
            &ip,
            &status,
        );
    });
}

pub(crate) async fn check_runtime(package: &AppPackage) -> Result<()> {
    if package.needs_docker() {
        let compose = package.is_container();
        let requirements = crate::docker::daemon::requirements(compose, false).await;
        anyhow::ensure!(
            requirements.engine.is_some(),
            "Docker Engine is unavailable"
        );
        anyhow::ensure!(
            !compose || requirements.compose.is_some(),
            "Docker Compose plugin is unavailable"
        );
    }
    Ok(())
}

fn validate_dependencies(state: &AppState, package: &AppPackage) -> Result<()> {
    for dependency in package.requires.iter().filter(|dep| *dep != "docker") {
        let installed = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE package=?1)",
                [dependency],
                |r| r.get::<_, bool>(0),
            )?)
        })?;
        anyhow::ensure!(installed, "install required service {dependency} first");
    }
    Ok(())
}

fn meets_expectation(expected: &str, actual: &str) -> bool {
    expected == actual || (expected == "installed" && matches!(actual, "running" | "stopped"))
}

async fn resolve_execution(
    state: &AppState,
    package: &AppPackage,
    source_instance: Option<i64>,
) -> Result<(PathBuf, Option<String>)> {
    let catalog = state.catalog.clone();
    let id = package.id.clone();
    tokio::task::spawn_blocking(move || {
        if let Some(install_id) = source_instance {
            return Ok((catalog.management_dir(&id, install_id)?, None));
        }
        let (dir, key) = catalog.capture_bundle(&id)?;
        Ok((dir, Some(key)))
    })
    .await?
}
