//! Application addresses and Compose configuration.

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

/// Keep the manifest's bind choice separate from an optional, validated interface IP.
/// Installation and reconfiguration must resolve the same Docker environment.
pub(super) fn container_env(
    state: &AppState,
    action: &ActionSpec,
    cfg: &ContainerAdvancedConfig,
    params: &mut BTreeMap<String, String>,
    instance: &str,
) -> Result<BTreeMap<String, String>, ApiError> {
    let snap = state.telemetry.snapshot();
    let mut env = prepare_container_advanced(
        cfg,
        snap.cpu.cores.max(1) as f64,
        snap.memory.total as f64 / (1024.0 * 1024.0),
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    env.insert("ARMILORE_INSTANCE_NAME".into(), instance.to_owned());
    // Validate and persist the actual defaults even for clients which submit
    // only edited fields. Preserve an explicitly empty extension selection.
    for field in &action.fields {
        if (field.key == "site_dir" || field.key == "port" || field.key.ends_with("_port"))
            && params.get(&field.key).is_none_or(String::is_empty)
            && let Some(value) = &field.default
        {
            params.insert(field.key.clone(), value.clone());
        }
    }
    if action.fields.iter().any(|f| f.key == "bind") {
        let bind = if cfg.allow_port {
            "0.0.0.0"
        } else {
            "127.0.0.1"
        };
        params.insert("bind".into(), bind.into());
        let ip = cfg.specify_ip.trim();
        if cfg.allow_port && !ip.is_empty() {
            let address = ip
                .parse::<std::net::IpAddr>()
                .map_err(|_| ApiError::bad_request("invalid listen IP address"))?;
            env.insert("ARG_BIND".into(), address.to_string());
        }
    }
    Ok(env)
}

#[derive(Deserialize)]
pub struct UpdateAppConfigRequest {
    revision: Option<String>,
    recipe_revision: Option<String>,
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

pub async fn update_installed_config(
    State(state): State<AppState>,
    Path((_entrance, install_id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<UpdateAppConfigRequest>,
) -> ApiResult {
    let actor = user.username;
    let ip = client_ip(&headers);
    let web_ui = req.web_ui.map(|url| url.trim().to_owned());
    if web_ui
        .as_deref()
        .is_some_and(|url| !crate::catalog::valid_web_ui(url))
    {
        return Err(ApiError::bad_request(
            "expected an HTTP(S) URL without credentials (maximum 2048 bytes)",
        ));
    }
    if req.web_ui_only {
        let instance = state
            .catalog
            .load_installed_config(install_id)?
            .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
        let _lock =
            crate::ops::try_lock_resource(&format!("app:{}", instance.id)).ok_or_else(|| {
                ApiError {
                    status: axum::http::StatusCode::CONFLICT,
                    message: "wait for the application task to finish before updating its address"
                        .into(),
                }
            })?;
        let url = web_ui
            .as_deref()
            .ok_or_else(|| ApiError::bad_request("web_ui is required"))?;
        if !state
            .catalog
            .update_installed_instance_web_ui(install_id, url)?
        {
            return Err(ApiError::not_found("installed instance not found"));
        }
        state.db.log_operation(
            "app",
            "web_ui.update",
            &instance.instance_name,
            &actor,
            &ip,
            "success",
        );
        return ok_value(json!({ "saved": true }));
    }
    let checkout = super::action_checkout()?;
    let mut cfg = state
        .catalog
        .load_installed_config(install_id)?
        .ok_or_else(|| ApiError::not_found("installed instance not found"))?;
    let package_id = &cfg.id;
    let mut package = state
        .catalog
        .installed_package(package_id, &cfg.deployment, install_id)
        .map_err(|e| {
            ApiError::bad_request(format!("no usable local runner for {package_id}: {e}"))
        })?;
    if !package.installed {
        return Err(ApiError::bad_request("application is not installed"));
    }

    package
        .check_compatibility()
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if cfg.version.is_empty() {
        return Err(ApiError::bad_request(
            "installed Compose release is unknown; cannot safely reconfigure this instance",
        ));
    }
    let revision = req.revision.filter(|s| !s.is_empty()).ok_or_else(|| {
        ApiError::bad_request("reopen application settings to load the current revision")
    })?;
    let copy = state.clone();
    let target = cfg.clone();
    let refresh = req.recipe_revision.is_some();
    let (current, update) = tokio::task::spawn_blocking(move || {
        use crate::catalog::instances::snapshots;
        let view = snapshots::compose_view(&copy, &target)?;
        let update = if refresh && !view.pinned {
            copy.catalog.recipe_update(&target)?
        } else {
            None
        };
        Ok::<_, anyhow::Error>((view, update))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if current.revision != revision {
        return Err(ApiError {
            status: axum::http::StatusCode::CONFLICT,
            message: "Compose files or parameters changed, reopen the application settings".into(),
        });
    }
    let replacement = if let Some(expected) = &req.recipe_revision {
        let update = update.filter(|u| &u.revision == expected).ok_or_else(|| {
            ApiError::conflict("application recipe changed, review settings again")
        })?;
        package = update.package;
        Some(update.compose)
    } else {
        None
    };
    let install_action = package
        .actions
        .iter()
        .find(|a| a.id == "install")
        .cloned()
        .ok_or_else(|| ApiError::bad_request("package has no install schema"))?;

    install_action.migrate_install_params(&mut cfg.params);
    let mut active = cfg.advanced.clone();
    if current.external.is_some() {
        active.edit_compose = true;
    }
    let advanced = req.advanced.unwrap_or_else(|| active.clone());
    let mut params = req.params;
    // Read installation-only values from the pinned instance. The catalog
    // selector is already represented by cfg.version.
    for field in &install_action.fields {
        if field.is_release_selector() {
            continue;
        }
        let previous = cfg.params.get(&field.key).or(field.default.as_ref());
        if field.install_only {
            let value = previous.map(String::as_str).unwrap_or_default();
            if field.required && value.trim().is_empty() {
                return Err(ApiError::bad_request(format!(
                    "missing installation parameter {}",
                    field.key
                )));
            }
            if params.get(&field.key).is_some_and(|v| v != value) {
                return Err(ApiError::bad_request(format!(
                    "{} is only used during initialization",
                    field.key
                )));
            }
            params.insert(field.key.clone(), value.to_owned());
        } else if let Some(value) = previous {
            params
                .entry(field.key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    let instance_name = cfg.instance_name.clone();
    let mut extra_env = container_env(
        &state,
        &install_action,
        &advanced,
        &mut params,
        &instance_name,
    )?;
    extra_env.insert(
        "ARMILORE_CURRENT_NAME".into(),
        cfg.advanced.container_name.clone(),
    );

    // The runner snapshots the active Compose file before applying a replacement.
    // Reset to this instance's pinned template, even if the catalog has since changed.
    let (compose_override, saved_compose) = if advanced.edit_compose {
        let yaml = req
            .docker_compose
            .or(current.external)
            .unwrap_or(cfg.docker_compose);
        validate_compose_yaml(&yaml).map_err(|e| ApiError::bad_request(e.to_string()))?;
        (Some(yaml.clone()), yaml)
    } else if let Some(template) = replacement {
        (Some(template), String::new())
    } else if active.edit_compose {
        validate_compose_yaml(&cfg.raw_compose)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        (Some(cfg.raw_compose), String::new())
    } else {
        (None, String::new())
    };

    // Installation selections describe the initial image, not its current
    // extensions. Preserve the receipt but never replay these choices against
    // a different release or overwrite workbench changes on reconfiguration.
    let mut reconfigure = install_action;
    let mut current_params = params.clone();
    reconfigure.fields.retain(|field| {
        if field.install_only && field.kind == "multiselect" {
            current_params.remove(&field.key);
            return false;
        }
        true
    });
    let mut prepared = prepare_action(&package, &reconfigure, &cfg.version, &current_params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    advanced
        .runtime_overlay(&state, &package.capabilities, &instance_name, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if crate::catalog::web::is_server(&package.capabilities) {
        crate::catalog::web::check_settings(&state, Some(install_id), &params, &advanced)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    let (dir, _) = runner::app_paths(&state, &package, (!refresh).then_some(install_id))
        .map_err(ApiError::bad_request)?;
    package
        .resolve_image_tag(&dir, &mut prepared)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if prepared.env.get("ARG_TAG") != cfg.params.get("tag") {
        return Err(ApiError::bad_request(
            "use Upgrade to change the image version",
        ));
    }
    let exec_action_id = "reconfigure";
    let exec_action = ActionSpec {
        id: exec_action_id.to_string(),
        destructive: true,
        label: HashMap::new(),
        resource: String::new(),
        fields: reconfigure.fields,
    };

    let Some(task_id) =
        runner::queue::action(&state.db, &package.id, exec_action_id, &instance_name)?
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
            checkout_revision: *checkout,
            package,
            operator_id: None,
            action: exec_action,
            prepared,
            extra_env,
            compose_override,
            post_state: PostRunState::Reconfigure {
                recipe_revision: req.recipe_revision,
                revision,
                install_id,
                web_ui,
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
