//! Installed instance lifecycle operations (start/stop/restart/reload/upgrade/rollback/uninstall)
//! and capability-driven uninstall dependency checks.

use super::store::operator_grants;
use crate::catalog::actions::{PreparedAction, prepare_action};
use crate::catalog::runner::{self, PostRunState, Run};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

/// Inspect the target, its dependents and its snapshots under one checkout guard.
pub async fn delete_check(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    super::read_catalog(move || {
        let Some(cfg) = state.catalog.load_installed_config(install_id)? else {
            return Err(ApiError::not_found("installed instance not found"));
        };
        let references = state
            .catalog
            .instance_references(&cfg)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let (history, history_error) =
            match crate::catalog::instances::snapshots::library::summary(&state, &cfg) {
                Ok(summary) => (Some(summary), None),
                Err(err) => (None, Some(err.to_string())),
            };
        ok_value(json!({"references":references,"history":history,"history_error":history_error}))
    })
    .await
}

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct OperateAppRequest {
    #[serde(skip)]
    retry_parent: Option<i64>,
    #[serde(skip)]
    operator_id: Option<i64>,
    action: String,
    archive_revision: Option<String>,
    #[serde(default)]
    params: BTreeMap<String, String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expected_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recommended: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    remove_modules: Vec<String>,
    #[serde(default)]
    pull_image: Option<bool>,
    #[serde(default)]
    backup: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    upgrade_backup_revision: Option<String>,
    #[serde(default)]
    keep_stopped: bool,
    #[serde(default)]
    force_delete: bool,
    #[serde(default)]
    delete_image: bool,
    #[serde(default)]
    delete_data: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    purge_snapshot_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rollback_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rebuild_revision: Option<String>,
}

impl OperateAppRequest {
    pub(in crate::http::handlers) fn from_replay(
        parent: i64,
        plan: &crate::tasks::Replay,
    ) -> Result<Self, ApiError> {
        let mut req: Self = serde_json::from_value(plan.request.clone())?;
        if req.action != plan.action
            || !matches!(
                req.action.as_str(),
                "start" | "stop" | "restart" | "reload" | "upgrade" | "backup"
            )
        {
            return Err(ApiError::bad_request("this action requires a new request"));
        }
        req.retry_parent = Some(parent);
        Ok(req)
    }
    pub(in crate::http::handlers) fn new(action: String, params: BTreeMap<String, String>) -> Self {
        Self {
            action,
            params,
            ..Self::default()
        }
    }
}

pub async fn operate_installed(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Json(req): Json<OperateAppRequest>,
) -> ApiResult {
    let req = if user.is_admin() {
        req
    } else {
        if user.role != "operator"
            || !matches!(req.action.as_str(), "start" | "stop" | "restart" | "reload")
            || !operator_grants(&state, user.id)?.contains(&install_id)
        {
            state.db.log_operation(
                "app",
                "denied",
                &format!("instance#{install_id}"),
                &user.username,
                &client_ip(&headers),
                "denied",
            );
            return Err(ApiError::forbidden(
                "service action not permitted for this instance",
            ));
        }
        OperateAppRequest {
            action: req.action,
            operator_id: Some(user.id),
            ..Default::default()
        }
    };
    if req.action.trim() == "rebuild" {
        let revision = req
            .rebuild_revision
            .as_deref()
            .ok_or_else(|| ApiError::bad_request("review the deployment first"))?;
        crate::catalog::rebuild::verify(
            &state,
            install_id,
            revision,
            req.pull_image.unwrap_or(false),
        )
        .await
        .map_err(|e| ApiError {
            status: StatusCode::CONFLICT,
            message: e.to_string(),
        })?;
    }
    if req.action.trim() == "rollback" {
        let revision = req
            .rollback_revision
            .as_deref()
            .ok_or_else(|| ApiError::bad_request("review the previous deployment first"))?;
        crate::catalog::rollback::verify(&state, install_id, revision, req.keep_stopped)
            .await
            .map_err(|e| ApiError {
                status: StatusCode::CONFLICT,
                message: e.to_string(),
            })?;
    }
    let (task_id, _) = enqueue_instance(
        state,
        None,
        install_id,
        user.username,
        client_ip(&headers),
        req,
    )
    .await?;
    ok_value(json!({"id": task_id, "status": "running"}))
}

/// Return the actual instance name together with the reserved task for MCP callers.
pub(in crate::http::handlers) async fn enqueue_instance(
    state: AppState,
    package_id: Option<String>,
    install_id: i64,
    actor: String,
    ip: String,
    req: OperateAppRequest,
) -> Result<(i64, String), ApiError> {
    // Validating the installed archive and its dependents can involve many
    // files. Never run these reads on an async worker handling other requests.
    tokio::task::spawn_blocking(move || {
        prepare_instance(state, package_id.as_deref(), install_id, actor, ip, req)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
}

fn prepare_instance(
    state: AppState,
    expected_package: Option<&str>,
    install_id: i64,
    actor: String,
    ip: String,
    req: OperateAppRequest,
) -> Result<(i64, String), ApiError> {
    let checkout = super::action_checkout()?;
    let action_id = req.action.trim().to_string();
    if req.purge_snapshot_revision.is_some()
        && (action_id != "uninstall" || req.operator_id.is_some())
    {
        return Err(ApiError::bad_request(
            "snapshot cleanup requires administrator uninstall",
        ));
    }
    if action_id == "install" {
        return Err(ApiError::bad_request(
            "use the install endpoint to create an instance",
        ));
    }
    if action_id.is_empty() {
        return Err(ApiError::bad_request("action is required"));
    }

    let cfg = state
        .catalog
        .load_installed_config(install_id)?
        .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
    if expected_package.is_some_and(|id| cfg.id != id) {
        return Err(ApiError::bad_request(
            "instance belongs to a different package",
        ));
    }
    let package_id = cfg.id.as_str();
    let package = if action_id == "upgrade" {
        state.catalog.package_for_upgrade(&cfg)
    } else {
        state
            .catalog
            .installed_package(package_id, &cfg.deployment, install_id)
    }
    .map_err(|e| ApiError::bad_request(format!("no usable local runner for {package_id}: {e}")))?;

    // Force is a container cleanup option, not approval to break live references.
    if action_id == "uninstall" {
        state
            .catalog
            .check_instance_removal(&cfg)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    let is_container = package.is_container();
    if let Some(revision) = req.upgrade_backup_revision.as_deref()
        && (!is_container
            || action_id != "upgrade"
            || !req.backup
            || req.delete_image
            || !package
                .capabilities
                .iter()
                .any(|cap| cap == "container.upgrade_backup")
            || revision.len() != 64
            || !revision.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(ApiError::bad_request(
            "review the offline application backup and retain the current image",
        ));
    }
    if req.keep_stopped && (action_id != "rollback" || !is_container) {
        return Err(ApiError::bad_request(
            "a stopped deployment requires a container rollback",
        ));
    }
    let action = package
        .actions
        .iter()
        .find(|a| a.id == action_id)
        .cloned()
        .ok_or_else(|| {
            ApiError::bad_request(format!(
                "unsupported action '{action_id}' for {}",
                package.id
            ))
        })?;

    if cfg.version.is_empty() && action.needs_installed_version(is_container) {
        return Err(ApiError::bad_request(
            "installed version is unknown; cannot select a target version safely",
        ));
    }
    let version = if action_id == "upgrade" {
        let target = req
            .version
            .as_deref()
            .ok_or_else(|| ApiError::bad_request("upgrade version is required"))?;
        if action.resource == "version" && target != cfg.version {
            return Err(ApiError::bad_request(
                "upgrade the selected runtime series only",
            ));
        }
        let current = if is_container {
            cfg.params.get("tag").unwrap_or(&cfg.version)
        } else {
            &cfg.version
        };
        if req.expected_version.as_ref() != Some(current) {
            return Err(ApiError::conflict("update selection changed"));
        }
        if req.recommended == Some(true)
            && (package.recommended_upgrade(&cfg) != Some(target)
                || !req.params.is_empty()
                || !req.remove_modules.is_empty()
                || req.delete_image
                || (is_container && req.pull_image != Some(true))
                || !action.can_reuse_upgrade(&cfg.params, cfg.advanced.edit_compose))
        {
            return Err(ApiError::conflict("update selection changed"));
        }
        target
    } else {
        if req.version.is_some() || req.expected_version.is_some() || req.recommended.is_some() {
            return Err(ApiError::bad_request(
                "only upgrades accept a release selection",
            ));
        }
        cfg.version.as_str()
    };
    let replay_request = if matches!(
        action_id.as_str(),
        "start" | "stop" | "restart" | "reload" | "upgrade" | "backup"
    ) && req.params.keys().all(|k| k == "tag")
        && req.upgrade_backup_revision.is_none()
        && req.remove_modules.is_empty()
        && !req.force_delete
        && !req.delete_data
        && !req.delete_image
    {
        Some(serde_json::to_value(&req)?)
    } else {
        None
    };
    let mut params = req.params;
    if action_id == "upgrade" {
        let previous = action.saved_build_profile(&cfg.params);
        if !params.contains_key("build")
            && let Some(method) = cfg.params.get("build")
            && action
                .fields
                .iter()
                .any(|f| f.key == "build" && f.options.contains(method))
        {
            params.insert("build".into(), method.clone());
        }
        // An omitted selection retains the instance settings. An explicit
        // empty selection rebuilds with the standard modules only.
        if !params.contains_key("profile")
            && params.get("build").is_none_or(|method| method == "source")
            && let Some(profile) = &previous
        {
            params.insert("profile".into(), profile.clone());
        }
        // Never drop a newly enabled module based on a different tab's old
        // upgrade form. A prebuilt package contains no optional source modules.
        if action
            .fields
            .iter()
            .any(|f| f.key == "profile" && f.kind == "multiple")
            || !req.remove_modules.is_empty()
        {
            let next = params
                .get("profile")
                .map(String::as_str)
                .unwrap_or_default();
            let removed = previous
                .as_deref()
                .unwrap_or_default()
                .split(',')
                .filter(|module| !module.is_empty() && !next.split(',').any(|key| key == *module));
            if !removed.eq(req.remove_modules.iter().map(String::as_str)) {
                return Err(ApiError {
                    status: StatusCode::CONFLICT,
                    message: "build module selection changed, review the modules to remove".into(),
                });
            }
        }
    }
    let mut prepared: PreparedAction = prepare_action(&package, &action, version, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if action_id == "restore" && action.fields.iter().any(|field| field.key == "archive") {
        let name = params
            .get("archive")
            .ok_or_else(|| ApiError::bad_request("select an archive"))?;
        let revision = req
            .archive_revision
            .ok_or_else(|| ApiError::bad_request("refresh and select a backup"))?;
        crate::catalog::archives::verify(
            &package,
            &state.layout.backup_dir,
            install_id,
            name,
            &revision,
        )
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        prepared.archive_revision = Some(revision);
    }
    let (dir, _) = runner::app_paths(
        &state,
        &package,
        (action_id != "upgrade").then_some(install_id),
    )
    .map_err(ApiError::bad_request)?;
    if action_id == "upgrade" {
        package
            .resolve_image_tag(&dir, &mut prepared)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        let installed = if is_container {
            cfg.params.get("tag").unwrap_or(&cfg.version)
        } else {
            &cfg.version
        };
        if !package
            .lifecycle
            .permits_upgrade(installed, &prepared.selected_version)
        {
            return Err(ApiError::bad_request(
                "incompatible upgrade or downgrade: use a separate data migration",
            ));
        }
    }

    let mut extra_env = BTreeMap::new();
    if let Some(pull) = req.pull_image {
        extra_env.insert(
            "ARMILORE_PULL_IMAGE".into(),
            if pull { "1" } else { "0" }.into(),
        );
    }
    if req.backup && action_id == "upgrade" {
        extra_env.insert("ARMILORE_BACKUP".into(), "1".into());
    }
    if req.delete_image && action_id == "upgrade" && is_container {
        extra_env.insert("ARMILORE_DELETE_IMAGE".into(), "1".into());
    }
    if action_id == "uninstall" {
        if is_container && req.force_delete {
            extra_env.insert("ARMILORE_FORCE_DELETE".into(), "1".into());
        }
        if req.delete_image {
            extra_env.insert("ARMILORE_DELETE_IMAGE".into(), "1".into());
        }
        if req.delete_data {
            extra_env.insert("ARMILORE_DELETE_DATA".into(), "1".into());
        }
    }

    if is_container {
        if action_id == "upgrade" && !cfg.advanced.edit_compose {
            extra_env.insert("ARMILORE_REFRESH_TEMPLATE".into(), "1".into());
        }
        if !cfg.instance_name.trim().is_empty() {
            extra_env.insert(
                "ARMILORE_INSTANCE_NAME".into(),
                cfg.instance_name.trim().to_string(),
            );
        }
        if !cfg.advanced.container_name.trim().is_empty() {
            extra_env.insert(
                "ARMILORE_CONTAINER_NAME".into(),
                cfg.advanced.container_name.trim().to_string(),
            );
        }
    }

    let post_state = match action_id.as_str() {
        "rollback" if is_container => PostRunState::Rollback {
            install_id,
            keep_stopped: req.keep_stopped,
            revision: req
                .rollback_revision
                .ok_or_else(|| ApiError::bad_request("review the previous deployment first"))?,
        },
        "rollback" => return Err(ApiError::bad_request("expected a container application")),
        "rebuild" if is_container => PostRunState::Rebuild {
            install_id,
            revision: req
                .rebuild_revision
                .ok_or_else(|| ApiError::bad_request("review the deployment first"))?,
            pull: req.pull_image.unwrap_or(false),
        },
        "start" | "restart" | "reload" => PostRunState::ServiceStatus {
            install_id,
            status: "running".to_string(),
        },
        "stop" => PostRunState::ServiceStatus {
            install_id,
            status: "stopped".to_string(),
        },
        "upgrade" => PostRunState::Upgrade {
            install_id,
            backup_revision: req.upgrade_backup_revision,
        },
        "uninstall" => PostRunState::Uninstall {
            install_id,
            purge_snapshot_revision: req.purge_snapshot_revision,
        },
        _ => PostRunState::NoChange { install_id },
    };

    let replay = replay_request
        .filter(|_| prepared.stdin.is_none())
        .map(|request| crate::tasks::Replay {
            instance: install_id,
            package: package.id.clone(),
            name: cfg.instance_name.clone(),
            version: cfg.version.clone(),
            deployment: cfg.deployment.clone(),
            action: action.id.clone(),
            request,
            release: prepared.selected_version.clone(),
        });
    let Some(task_id) = runner::queue::reserve(
        &state.db,
        &package.id,
        &action.id,
        &cfg.instance_name,
        runner::queue::Operation {
            owner: req.operator_id.map(|id| (id, install_id)),
            replay: replay.as_ref(),
            retry_parent: req.retry_parent,
            upgrade: (action_id == "upgrade").then_some(&cfg),
            recommended: req
                .version
                .as_deref()
                .filter(|_| req.recommended == Some(true)),
        },
    )
    .map_err(|e| {
        if e.to_string() == "update selection changed" {
            ApiError::conflict(e.to_string())
        } else {
            ApiError::bad_request(e.to_string())
        }
    })?
    else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    let target_name = cfg.instance_name;
    state
        .db
        .log_operation("app", &action.id, &target_name, &actor, &ip, "started");

    runner::spawn(
        state,
        Run {
            task_id,
            checkout_revision: *checkout,
            package,
            operator_id: req.operator_id,
            action,
            prepared,
            extra_env,
            compose_override: None,
            post_state,
            target: target_name.clone(),
            actor,
            ip,
        },
    );

    Ok((task_id, target_name))
}
