//! Installed instance lifecycle operations (start/stop/restart/reload/upgrade/rollback/uninstall)
//! and capability-driven uninstall dependency checks.

use super::store::operator_grants;
use crate::catalog::ActionSpec;
use crate::catalog::actions::{PreparedAction, prepare_action};
use crate::catalog::runner::{self, PostRunState, Run};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeMap, HashMap};

/// Checks whether websites or other installed apps depend on this instance before uninstalling.
/// Driven purely by declared manifest capabilities (`web_server`, `runtime.fastcgi`, `requires`).
pub async fn delete_check(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let Some(cfg) = state.catalog.load_installed_config(install_id)? else {
        return Err(ApiError::not_found("installed instance not found"));
    };
    ok_value(json!({"references": instance_references(&state, &cfg)?}))
}

pub(crate) fn check_instance_removal(
    state: &AppState,
    cfg: &crate::catalog::InstalledAppConfig,
) -> anyhow::Result<()> {
    let refs = instance_references(state, cfg).map_err(|e| anyhow::anyhow!("{}", e.message))?;
    let names = refs
        .iter()
        .filter_map(|r| r["name"].as_str())
        .collect::<Vec<_>>()
        .join(", ");
    anyhow::ensure!(refs.is_empty(), "instance is in use by {names}");
    Ok(())
}

fn instance_references(
    state: &AppState,
    cfg: &crate::catalog::InstalledAppConfig,
) -> Result<Vec<serde_json::Value>, ApiError> {
    let packages = state.catalog.list_packages().unwrap_or_default();
    let own = state
        .catalog
        .installed_package(&cfg.id, &cfg.deployment, cfg.install_id)
        .ok();
    let target_pkg = own
        .as_ref()
        .or_else(|| packages.iter().find(|p| p.id == cfg.id));
    let is_web_server = target_pkg
        .map(|p| p.capabilities.iter().any(|c| c == "web_server"))
        .unwrap_or(cfg.id == "nginx");
    let is_fastcgi_runtime = target_pkg
        .map(|p| p.capabilities.iter().any(|c| c == "runtime.fastcgi"))
        .unwrap_or(cfg.id == "php");

    let mut refs = Vec::new();
    let websites: Vec<(String, String, String, String)> = state.db.with_conn(|c| {
        let mut stmt =
            c.prepare("SELECT primary_domain, provider, site_type, spec_json FROM websites")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;

    if is_web_server {
        for (domain, provider, _, raw) in &websites {
            let spec: serde_json::Value =
                serde_json::from_str(raw).map_err(|e| ApiError::internal(e.to_string()))?;
            let mode = crate::sites::nginx::Deployment::from_spec(&spec)?;
            if (mode == crate::sites::nginx::Deployment::System) != (cfg.deployment == "system") {
                continue;
            }
            if provider == &cfg.id || (provider.is_empty() && cfg.id == "nginx") {
                refs.push(json!({ "kind": "website", "name": domain }));
            }
        }
    }
    if is_fastcgi_runtime {
        let source = if cfg.deployment == "system" {
            "system"
        } else {
            "managed"
        };
        for (domain, _, site_type, spec_json) in &websites {
            if site_type != "php" {
                continue;
            }
            let spec: serde_json::Value =
                serde_json::from_str(spec_json).map_err(|e| ApiError::internal(e.to_string()))?;
            let binding = spec
                .get("php")
                .and_then(|v| v.as_str())
                .and_then(|id| id.split_once(':'));
            if binding.is_none_or(|(origin, version)| {
                origin == source && (cfg.version.is_empty() || version == cfg.version)
            }) {
                refs.push(json!({ "kind": "website", "name": domain }));
            }
        }
    }

    let installed_instances = state.catalog.list_installed_instances()?;
    for inst in &installed_instances {
        if inst.install_id == cfg.install_id || inst.adopted {
            continue;
        }
        let pinned = state
            .catalog
            .installed_package(&inst.package, &inst.deployment, inst.install_id)
            .ok();
        if let Some(pkg) = pinned
            .as_ref()
            .or_else(|| packages.iter().find(|p| p.id == inst.package))
            && pkg.requires.contains(&cfg.id)
        {
            let label = if inst.name != inst.package {
                format!("{} ({})", inst.app_name, inst.name)
            } else {
                inst.app_name.clone()
            };
            refs.push(json!({ "kind": "app", "name": label }));
        }
    }
    Ok(refs)
}

#[derive(Default, Deserialize, serde::Serialize)]
pub struct OperateAppRequest {
    #[serde(skip)]
    retry_parent: Option<i64>,
    #[serde(skip)]
    operator_id: Option<i64>,
    action: String,
    #[serde(default)]
    params: BTreeMap<String, String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    pull_image: Option<bool>,
    #[serde(default)]
    backup: bool,
    #[serde(default)]
    force_delete: bool,
    #[serde(default)]
    delete_image: bool,
    #[serde(default)]
    delete_data: bool,
}

impl OperateAppRequest {
    pub(in crate::http::handlers) fn from_replay(
        parent: i64,
        plan: &crate::task_recovery::Replay,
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

/// Lifecycle operation by package id.
pub async fn operate_app(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<OperateAppRequest>,
) -> ApiResult {
    let install_id = state
        .catalog
        .instance_id(&id, None)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    operate_inner(
        state,
        &id,
        install_id,
        user.username,
        client_ip(&headers),
        req,
    )
    .await
}

/// Lifecycle operation by `install_id` (multi-instance).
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
    let Some(cfg) = state.catalog.load_installed_config(install_id)? else {
        return Err(ApiError::not_found("installed instance not found"));
    };
    operate_inner(
        state,
        &cfg.id,
        Some(install_id),
        user.username,
        client_ip(&headers),
        req,
    )
    .await
}

async fn operate_inner(
    state: AppState,
    package_id: &str,
    install_id: Option<i64>,
    actor: String,
    ip: String,
    req: OperateAppRequest,
) -> ApiResult {
    let task_id = enqueue_instance(state, package_id, install_id, actor, ip, req)?;
    ok_value(json!({"id": task_id, "status": "running"}))
}

pub(in crate::http::handlers) fn enqueue_instance(
    state: AppState,
    package_id: &str,
    install_id: Option<i64>,
    actor: String,
    ip: String,
    req: OperateAppRequest,
) -> Result<i64, ApiError> {
    let action_id = req.action.trim().to_string();
    if action_id == "install" {
        return Err(ApiError::bad_request(
            "use the install endpoint to create an instance",
        ));
    }
    if action_id.is_empty() {
        return Err(ApiError::bad_request("action is required"));
    }

    let iid = install_id.ok_or_else(|| ApiError::not_found("installed instance not found"))?;
    let cfg = state
        .catalog
        .load_installed_config(iid)?
        .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
    if cfg.id != package_id {
        return Err(ApiError::bad_request(
            "instance belongs to a different package",
        ));
    }
    let adopted:Option<(String,String)>=state.db.with_conn(|c|{
        use rusqlite::OptionalExtension;
        Ok(c.query_row("SELECT service_unit,binary_path FROM app_installs WHERE id=?1 AND adopted=1 AND deployment='system'",
            [iid],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)
    })?;
    if let Some((unit, binary)) = adopted {
        if !state.full_host_access
            || !matches!(action_id.as_str(), "start" | "stop" | "restart" | "reload")
            || !crate::adopt::valid_unit(&unit)
        {
            return Err(ApiError::bad_request(
                "adopted services support service control only; detach to stop managing",
            ));
        }
        let task = runner::queue_for_member(
            &state.db,
            package_id,
            &action_id,
            &cfg.instance_name,
            req.operator_id.map(|member| (member, iid)),
            None,
            None,
        )?
        .ok_or_else(|| ApiError::bad_request("service has an active task"))?;
        crate::adopt::run_control(
            state,
            task,
            iid,
            cfg.id,
            cfg.instance_name,
            unit,
            binary,
            action_id,
            actor,
            ip,
            req.operator_id,
        );
        return Ok(task);
    }
    let package = if action_id == "upgrade" {
        state
            .catalog
            .package_for_install(package_id, Some(&cfg.deployment))
    } else {
        state
            .catalog
            .installed_package(package_id, &cfg.deployment, iid)
    }
    .map_err(|e| ApiError::bad_request(format!("no usable local runner for {package_id}: {e}")))?;

    if action_id == "uninstall" && !(req.force_delete && cfg.deployment == "container") {
        check_instance_removal(&state, &cfg).map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    if action_id == "restore" && package.capabilities.iter().any(|c| c == "database.sql") {
        let name = req
            .params
            .get("archive")
            .map(String::as_str)
            .unwrap_or_default();
        if !crate::http::handlers::databases::archive_matches(package_id, name)
            || !state
                .layout
                .backup_dir
                .join(name)
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            return Err(ApiError::bad_request(
                "backup file not found for this database engine",
            ));
        }
    }
    let is_container = package.kind == "container" || package.deployment == "container";
    let action = package
        .actions
        .iter()
        .find(|a| a.id == action_id)
        .cloned()
        .or_else(|| {
            if is_container && action_id == "rebuild" {
                Some(ActionSpec {
                    id: "rebuild".into(),
                    destructive: true,
                    label: HashMap::new(),
                    resource: String::new(),
                    fields: vec![],
                })
            } else {
                None
            }
        })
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
    let replay_request = if matches!(
        action_id.as_str(),
        "start" | "stop" | "restart" | "reload" | "upgrade" | "backup"
    ) && req
        .params
        .keys()
        .all(|k| matches!(k.as_str(), "version" | "tag"))
        && !req.force_delete
        && !req.delete_data
        && !req.delete_image
    {
        Some(serde_json::to_value(&req)?)
    } else {
        None
    };
    let mut params = req.params;
    if (action_id != "upgrade" || action.resource == "version")
        && action.fields.iter().any(|f| f.key == "version")
        && !cfg.version.is_empty()
    {
        if params
            .get("version")
            .is_some_and(|v| !v.is_empty() && v != &cfg.version)
        {
            return Err(ApiError::bad_request(
                "version does not match the selected instance",
            ));
        }
        params.insert("version".into(), cfg.version.clone());
    }

    if action_id == "upgrade"
        && let Some(ref v) = req.version
        && !v.trim().is_empty()
    {
        for key in ["tag", "version"] {
            if action.fields.iter().any(|f| f.key == key)
                && params.get(key).map(|s| s.trim().is_empty()).unwrap_or(true)
            {
                params.insert(key.to_string(), v.trim().to_string());
            }
        }
    }

    let mut prepared: PreparedAction = prepare_action(&package, &action, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if action_id != "upgrade" {
        prepared.selected_version = cfg.version.clone();
    }
    if action_id == "upgrade"
        && let Some(ref v) = req.version
        && !v.trim().is_empty()
    {
        if action.resource == "version" && v.trim() != cfg.version {
            return Err(ApiError::bad_request(
                "upgrade the selected runtime series only",
            ));
        }
        if package.deployment == "standalone"
            && let Some(selected) = prepared.env.get("ARG_VERSION")
            && selected != v.trim()
        {
            return Err(ApiError::bad_request("conflicting upgrade versions"));
        }
        prepared.selected_version = v.trim().to_string();
    }

    if action_id == "upgrade"
        && !package
            .lifecycle
            .permits_upgrade(&cfg.version, &prepared.selected_version)
    {
        return Err(ApiError::bad_request(
            "incompatible upgrade or downgrade: use a separate data migration",
        ));
    }
    let (dir, _) = runner::app_paths(
        &state,
        &package,
        if action_id == "upgrade" {
            None
        } else {
            Some(iid)
        },
    )
    .map_err(ApiError::bad_request)?;
    if action_id == "upgrade" {
        crate::catalog::manifest::select_template(
            &package,
            &dir,
            req.version.as_deref().unwrap_or_default(),
            &mut prepared,
        )
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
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
        if req.force_delete {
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
        if action_id == "rollback"
            && let Some(previous) = state.catalog.rollback_container(iid, &cfg.instance_name)?
        {
            extra_env.insert("ARMILORE_ROLLBACK_NAME".into(), previous);
        }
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
        "start" | "restart" | "reload" | "rebuild" | "rollback" => PostRunState::ServiceStatus {
            install_id,
            status: "running".to_string(),
        },
        "stop" => PostRunState::ServiceStatus {
            install_id,
            status: "stopped".to_string(),
        },
        "upgrade" => PostRunState::Upgrade { install_id },
        "uninstall" => PostRunState::Uninstall { install_id },
        _ => PostRunState::NoChange { install_id },
    };

    let replay = replay_request
        .filter(|_| prepared.stdin.is_none())
        .map(|request| crate::task_recovery::Replay {
            instance: iid,
            package: package.id.clone(),
            name: cfg.instance_name.clone(),
            version: cfg.version.clone(),
            deployment: cfg.deployment.clone(),
            action: action.id.clone(),
            request,
            release: prepared.selected_version.clone(),
        });
    let target_name = cfg.instance_name;

    let Some(task_id) = runner::queue_for_member(
        &state.db,
        &package.id,
        &action.id,
        &target_name,
        req.operator_id.map(|id| (id, iid)),
        replay.as_ref(),
        req.retry_parent,
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?
    else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    state
        .db
        .log_operation("app", &action.id, &target_name, &actor, &ip, "started");

    runner::spawn(
        state,
        Run {
            task_id,
            package,
            operator_id: req.operator_id,
            action,
            prepared,
            extra_env,
            compose_override: None,
            post_state,
            target: target_name,
            actor,
            ip,
        },
    );

    Ok(task_id)
}
