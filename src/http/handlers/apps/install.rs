//! Reserve and install an application instance.

use crate::catalog::ContainerAdvancedConfig;
use crate::catalog::actions::{prepare_action, validate_compose_yaml};
use crate::catalog::runner::{self, PostRunState, Run};
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

// Keep an explicitly disabled public binding distinct from an omitted switch.
// The persisted configuration continues to record the resolved boolean.
#[derive(Default, Deserialize)]
struct InstallOptions {
    allow_port: Option<bool>,
    #[serde(flatten)]
    config: ContainerAdvancedConfig,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstallAppRequest {
    #[serde(default)]
    name: String,
    version: String,
    #[serde(default)]
    params: BTreeMap<String, String>,
    #[serde(default)]
    advanced: InstallOptions,
    #[serde(default)]
    docker_compose: String,
    #[serde(default)]
    compose_revision: String,
    #[serde(default)]
    pin_home: bool,
}

pub async fn install_app(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<InstallAppRequest>,
) -> ApiResult {
    let checkout = super::action_checkout()?;
    let package = state
        .catalog
        .package_for_install(&id)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;

    let install_action = package
        .actions
        .iter()
        .find(|a| a.id == "install")
        .cloned()
        .ok_or_else(|| ApiError::bad_request("package has no install action"))?;

    let mut params = req.params;
    let version = req.version.as_str();
    let name = req.name.trim();
    let instance_name = if name.is_empty() { &package.id } else { name }.to_owned();
    if instance_name.len() > 64 || !crate::docker::project_name(&instance_name) {
        return Err(ApiError::bad_request(
            "use up to 64 lowercase letters, digits, hyphens or underscores, starting with a letter or digit",
        ));
    }
    // Only new installs default to the instance name. An empty saved name
    // still denotes the legacy container named after its Compose project.
    let mut advanced = req.advanced.config;
    if let Some(field) = install_action.fields.iter().find(|f| f.key == "bind") {
        advanced.allow_port = match req.advanced.allow_port {
            Some(value) => value,
            None => match params.get("bind").map(String::as_str) {
                Some("127.0.0.1") => false,
                Some("0.0.0.0") => true,
                Some(_) => return Err(ApiError::bad_request("invalid bind address")),
                None => {
                    field.default.as_deref() == Some("0.0.0.0")
                        || state.catalog.load_store_settings()?.install_allow_port
                }
            },
        };
    }
    advanced.container_name = match advanced.container_name.trim() {
        "" => instance_name.clone(),
        name => name.to_owned(),
    };
    let mut compose_override = None;
    let mut saved_compose = String::new();

    let extra_env = super::config::container_env(
        &state,
        &install_action,
        &advanced,
        &mut params,
        &instance_name,
    )?;

    if advanced.edit_compose {
        validate_compose_yaml(&req.docker_compose)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        saved_compose = req.docker_compose.clone();
        compose_override = Some(req.docker_compose);
    }

    let mut prepared = prepare_action(&package, &install_action, version, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    advanced
        .runtime_overlay(&state, &package.capabilities, &instance_name, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if crate::catalog::web::is_server(&package.capabilities) {
        crate::catalog::web::check_settings(&state, None, &params, &advanced)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    let (dir, _) = runner::app_paths(&state, &package, None).map_err(ApiError::bad_request)?;
    runner::check_runtime()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    package
        .resolve_image_tag(&dir, &mut prepared)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if compose_override.is_some()
        && package.compose_revision(&dir, version)? != req.compose_revision
    {
        return Err(ApiError::conflict(
            "Compose template changed, reload the application",
        ));
    }

    let Some(task_id) = runner::queue::install(&state.db, &package, &instance_name)
        .map_err(|e| ApiError::bad_request(e.to_string()))?
    else {
        return Err(ApiError::bad_request(
            "another task for this application is already running",
        ));
    };

    let mut persisted_params = BTreeMap::new();
    for field in &install_action.fields {
        if field.is_release_selector() {
            continue;
        }
        let value = if field.kind == "password" {
            params.remove(&field.key).unwrap_or_default()
        } else {
            prepared
                .env
                .get(&format!("ARG_{}", field.key.to_ascii_uppercase()))
                .cloned()
                .unwrap_or_default()
        };
        persisted_params.insert(field.key.clone(), value);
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
            checkout_revision: *checkout,
            package,
            operator_id: None,
            action: install_action,
            prepared,
            extra_env,
            compose_override,
            post_state: PostRunState::Install(runner::Installation {
                instance_name: instance_name.clone(),
                params: persisted_params,
                advanced,
                compose_yaml: saved_compose,
                pin_home: req.pin_home,
            }),
            target: instance_name,
            actor,
            ip,
        },
    );

    ok_value(json!({ "id": task_id, "status": "running" }))
}
