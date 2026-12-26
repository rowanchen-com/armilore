//! Application installation and post-install container configuration updates.

use crate::catalog::actions::{prepare_action, prepare_container_advanced, validate_compose_yaml};
use crate::catalog::runner::{self, PostRunState, Run};
use crate::catalog::{ActionSpec, ContainerAdvancedConfig};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeMap, HashMap};

#[derive(Default, Deserialize)]
pub struct InstallAppRequest {
    #[serde(default)]
    name: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    deployment: Option<String>,
    #[serde(default)]
    params: BTreeMap<String, String>,
    #[serde(default)]
    advanced: ContainerAdvancedConfig,
    #[serde(default)]
    docker_compose: String,
    #[serde(default)]
    pin_home: bool,
}

impl InstallAppRequest {
    pub(in crate::http::handlers) fn from_task(
        name: String,
        deployment: Option<String>,
        params: BTreeMap<String, String>,
    ) -> Self {
        Self {
            name,
            deployment,
            params,
            ..Self::default()
        }
    }
}

/// Unified install endpoint driven 100% by `armilore-appstore` manifests.
/// Supports multi-instance container apps and multi-version native runtimes (e.g. PHP 8.3/8.4).
pub async fn install_app(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<InstallAppRequest>,
) -> ApiResult {
    let packages = state.catalog.list_packages()?;
    let package = state
        .catalog
        .package_for_install(&id, req.deployment.as_deref())
        .map_err(|err| ApiError::bad_request(err.to_string()))?;

    let install_action = package
        .actions
        .iter()
        .find(|a| a.id == "install")
        .cloned()
        .ok_or_else(|| ApiError::bad_request("package has no install action"))?;

    let is_container = package.kind == "container" || package.deployment == "container";
    let is_multi_version = install_action.resource == "version";
    if package.deployment == "system" {
        let adopted=state.db.with_conn(|c|Ok(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM app_installs WHERE package=?1 AND deployment='system' AND adopted=1)",
            [&package.id],|row|row.get::<_,bool>(0))?))?;
        if adopted {
            return Err(ApiError::bad_request(
                "this service is externally managed; detach before installing a system package",
            ));
        }
    }

    if !is_container && !package.conflicts.is_empty() {
        let installed_instances = state.catalog.list_installed_instances()?;
        for conflict_id in &package.conflicts {
            let native_conflict = installed_instances
                .iter()
                .any(|inst| &inst.package == conflict_id && inst.deployment != "container");
            if native_conflict {
                let conflict_name = packages
                    .iter()
                    .find(|p| &p.id == conflict_id)
                    .map(|p| p.name.as_str())
                    .unwrap_or(conflict_id.as_str());
                return Err(ApiError::bad_request(format!(
                    "{} conflicts with native installed {conflict_name}; use a Docker container instance to run both side-by-side",
                    package.name
                )));
            }
        }
    }

    let mut params = req.params;
    let req_ver = if package.deployment == "system" {
        ""
    } else {
        req.version.trim()
    };
    if !req_ver.is_empty() {
        if package.deployment == "standalone"
            && params
                .get("version")
                .is_some_and(|v| !v.is_empty() && v != req_ver)
        {
            return Err(ApiError::bad_request("conflicting install versions"));
        }
        for key in ["tag", "version"] {
            if install_action.fields.iter().any(|f| f.key == key)
                && params.get(key).map(|v| v.trim().is_empty()).unwrap_or(true)
            {
                params.insert(key.to_string(), req_ver.to_string());
            }
        }
    }

    if is_multi_version
        && params.get("version").is_none_or(|v| v.trim().is_empty())
        && let Some(version) = install_action
            .fields
            .iter()
            .find(|f| f.key == "version")
            .and_then(|f| f.default.clone())
    {
        params.insert("version".to_owned(), version);
    }
    let default_inst = if is_multi_version {
        let ver = params
            .get("version")
            .cloned()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| req_ver.to_string());
        if ver.is_empty() {
            package.id.clone()
        } else {
            format!("{}-{ver}", package.id)
        }
    } else {
        package.id.clone()
    };
    let instance_name = sanitize_instance_name(&req.name, &default_inst)?;

    if is_container
        && !instance_name
            .bytes()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        return Err(ApiError::bad_request(
            "container instance name must begin with a letter or number",
        ));
    }
    if is_multi_version {
        let version = params.get("version").map(String::as_str).unwrap_or(req_ver);
        if state.catalog.list_installed_instances()?.iter().any(|i| {
            i.package == package.id && i.version == version && i.deployment == package.deployment
        }) {
            return Err(ApiError::bad_request(
                "this runtime version is already installed",
            ));
        }
    }
    if state.catalog.install_name_exists(&instance_name)? {
        return Err(ApiError::bad_request(format!(
            "instance '{instance_name}' already exists; choose a different name or version"
        )));
    }

    let mut extra_env = BTreeMap::new();
    let mut compose_override = None;
    let mut saved_compose = String::new();

    if is_container {
        if install_action.fields.iter().any(|f| f.key == "bind") {
            let bind_val = if req.advanced.allow_port {
                let ip = req.advanced.specify_ip.trim();
                if ip.is_empty() {
                    "0.0.0.0".to_string()
                } else {
                    ip.to_string()
                }
            } else {
                "127.0.0.1".to_string()
            };
            if !params.contains_key("bind")
                || (req.advanced.allow_port
                    && params.get("bind").map(String::as_str) == Some("127.0.0.1"))
                || (!req.advanced.allow_port
                    && params.get("bind").map(String::as_str) == Some("0.0.0.0"))
            {
                params.insert("bind".to_string(), bind_val);
            }
        }

        let snap = state.telemetry.snapshot();
        let max_cpu = snap.cpu.cores.max(1) as f64;
        let max_mem_mb = (snap.memory.total as f64) / (1024.0 * 1024.0);
        extra_env = prepare_container_advanced(&req.advanced, max_cpu, max_mem_mb)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        extra_env.insert("ARMILORE_INSTANCE_NAME".into(), instance_name.clone());

        if req.advanced.edit_compose {
            validate_compose_yaml(&req.docker_compose)
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
            saved_compose = req.docker_compose.clone();
            compose_override = Some(req.docker_compose);
        }
    }

    let mut prepared = prepare_action(&package, &install_action, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if !req_ver.is_empty()
        && !install_action
            .fields
            .iter()
            .any(|f| f.key == "tag" || f.key == "version")
    {
        prepared.selected_version = req_ver.to_string();
    }

    if package.deployment == "system" && !install_action.fields.iter().any(|f| f.key == "version") {
        prepared.selected_version.clear();
    }
    let (dir, _) = runner::app_paths(&state, &package, None).map_err(ApiError::bad_request)?;
    crate::catalog::manifest::select_template(&package, &dir, req_ver, &mut prepared)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;

    let Some(task_id) = runner::queue(&state.db, &package.id, &install_action.id, &instance_name)?
    else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    let mut persisted_params = BTreeMap::new();
    for field in &install_action.fields {
        let val = params
            .get(&field.key)
            .cloned()
            .filter(|v| !v.is_empty())
            .or_else(|| field.default.clone())
            .unwrap_or_else(|| {
                if field.version_default {
                    prepared.selected_version.clone()
                } else {
                    String::new()
                }
            });
        persisted_params.insert(field.key.clone(), val);
    }

    let actor = user.username;
    let ip = client_ip(&headers);
    state
        .db
        .log_operation("app", "install", &instance_name, &actor, &ip, "started");

    runner::spawn(
        state,
        Run {
            task_id,
            package,
            operator_id: None,
            action: install_action,
            prepared,
            extra_env,
            compose_override,
            post_state: PostRunState::Install {
                instance_name: instance_name.clone(),
                params: persisted_params,
                advanced: req.advanced,
                compose_yaml: saved_compose,
                pin_home: req.pin_home,
            },
            target: instance_name,
            actor,
            ip,
        },
    );

    ok_value(json!({ "id": task_id, "status": "running" }))
}

#[derive(Deserialize)]
pub struct UpdateAppConfigRequest {
    #[serde(default)]
    web_ui_only: bool,
    #[serde(default)]
    web_ui: Option<String>,
    #[serde(default)]
    params: BTreeMap<String, String>,
    #[serde(default)]
    advanced: Option<ContainerAdvancedConfig>,
    #[serde(default)]
    docker_compose: Option<String>,
}

/// Post-install configuration adjustment by package id.
pub async fn update_app_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UpdateAppConfigRequest>,
) -> ApiResult {
    let install_id = state
        .catalog
        .instance_id(&id, None)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    update_config_inner(
        state,
        &id,
        install_id,
        user.username,
        client_ip(&headers),
        req,
    )
    .await
}

/// Post-install configuration adjustment by `install_id` (multi-instance).
pub async fn update_installed_config(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UpdateAppConfigRequest>,
) -> ApiResult {
    let Some(cfg) = state.catalog.load_installed_config(install_id)? else {
        return Err(ApiError::not_found("installed instance not found"));
    };
    update_config_inner(
        state,
        &cfg.id,
        Some(install_id),
        user.username,
        client_ip(&headers),
        req,
    )
    .await
}

async fn update_config_inner(
    state: AppState,
    package_id: &str,
    install_id: Option<i64>,
    actor: String,
    ip: String,
    req: UpdateAppConfigRequest,
) -> ApiResult {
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
    let package = state
        .catalog
        .installed_package(package_id, &cfg.deployment, iid)
        .map_err(|e| {
            ApiError::bad_request(format!("no usable local runner for {package_id}: {e}"))
        })?;
    if !package.installed {
        return Err(ApiError::bad_request("application is not installed"));
    }

    if !req.web_ui_only {
        if package.kind != "container" && package.deployment != "container" {
            return Err(ApiError::bad_request(
                "use the native configuration editor or a declared package action to change this service",
            ));
        }
        if cfg.version.is_empty() {
            return Err(ApiError::bad_request(
                "installed Compose release is unknown; cannot safely reconfigure this instance",
            ));
        }
        runner::app_paths(&state, &package, Some(iid)).map_err(ApiError::bad_request)?;
    }
    if let Some(ref url) = req.web_ui {
        let trimmed = url.trim();
        if !trimmed.is_empty()
            && !trimmed.starts_with("http://")
            && !trimmed.starts_with("https://")
        {
            return Err(ApiError::bad_request(
                "web_ui must start with http:// or https://",
            ));
        }
        if let Some(iid) = install_id {
            state
                .catalog
                .update_installed_instance_web_ui(iid, trimmed)?;
        }
        if req.web_ui_only {
            return ok_value(json!({ "saved": true }));
        }
    } else if req.web_ui_only {
        return Err(ApiError::bad_request("web_ui is required"));
    }

    let install_action = package
        .actions
        .iter()
        .find(|a| a.id == "install")
        .cloned()
        .ok_or_else(|| ApiError::bad_request("package has no install schema"))?;

    let is_container = package.kind == "container" || package.deployment == "container";
    let advanced = req.advanced.unwrap_or_default();
    let mut params = req.params;
    let mut extra_env = BTreeMap::new();
    let mut compose_override = None;
    let mut saved_compose = String::new();
    let instance_name = cfg.instance_name.clone();

    if is_container {
        if install_action.fields.iter().any(|f| f.key == "bind") {
            let bind_val = if advanced.allow_port {
                let ip_s = advanced.specify_ip.trim();
                if ip_s.is_empty() {
                    "0.0.0.0".to_string()
                } else {
                    ip_s.to_string()
                }
            } else {
                "127.0.0.1".to_string()
            };
            params.insert("bind".to_string(), bind_val);
        }

        let snap = state.telemetry.snapshot();
        let max_cpu = snap.cpu.cores.max(1) as f64;
        let max_mem_mb = (snap.memory.total as f64) / (1024.0 * 1024.0);
        extra_env = prepare_container_advanced(&advanced, max_cpu, max_mem_mb)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        extra_env.insert("ARMILORE_INSTANCE_NAME".into(), instance_name.clone());
        extra_env.insert(
            "ARMILORE_CURRENT_NAME".into(),
            cfg.advanced.container_name.clone(),
        );

        if advanced.edit_compose
            && let Some(yaml) = req.docker_compose
        {
            validate_compose_yaml(&yaml).map_err(|e| ApiError::bad_request(e.to_string()))?;
            saved_compose = yaml.clone();
            compose_override = Some(yaml);
        }
    }

    let mut prepared = prepare_action(&package, &install_action, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if !install_action
        .fields
        .iter()
        .any(|f| matches!(f.key.as_str(), "tag" | "version"))
        && !cfg.version.is_empty()
    {
        prepared.selected_version = cfg.version.clone();
    }
    let (dir, _) = runner::app_paths(&state, &package, Some(iid)).map_err(ApiError::bad_request)?;
    crate::catalog::manifest::select_template(&package, &dir, &cfg.version, &mut prepared)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let exec_action_id = "reconfigure";
    let exec_action = ActionSpec {
        id: exec_action_id.to_string(),
        destructive: true,
        label: HashMap::new(),
        resource: String::new(),
        fields: install_action.fields.clone(),
    };

    let Some(task_id) = runner::queue(&state.db, &package.id, exec_action_id, &instance_name)?
    else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    state
        .db
        .log_operation("app", "reconfigure", &instance_name, &actor, &ip, "started");

    runner::spawn(
        state,
        Run {
            task_id,
            package,
            operator_id: None,
            action: exec_action,
            prepared,
            extra_env,
            compose_override,
            post_state: PostRunState::Reconfigure {
                install_id,
                params,
                advanced,
                compose_yaml: saved_compose,
            },
            target: instance_name,
            actor,
            ip,
        },
    );

    ok_value(json!({ "id": task_id, "status": "running" }))
}

fn sanitize_instance_name(raw: &str, fallback: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(fallback.to_string());
    }
    if matches!(trimmed, "." | "..")
        || trimmed.len() > 64
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(ApiError::bad_request(
            "instance name may only contain letters, digits, '-', '_' and '.'",
        ));
    }
    Ok(trimmed.to_string())
}
