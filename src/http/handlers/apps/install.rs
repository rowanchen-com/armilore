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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstallAppRequest {
    #[serde(default)]
    name: String,
    version: String,
    #[serde(default)]
    params: BTreeMap<String, String>,
    #[serde(default)]
    advanced: ContainerAdvancedConfig,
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

    let is_container = package.is_container();
    let is_multi_version = install_action.resource == "version";

    let mut params = req.params;
    let version = req.version.as_str();
    let default_inst = if is_multi_version {
        format!("{}-{version}", package.id)
    } else {
        package.id.clone()
    };
    let instance_name = sanitize_instance_name(&req.name, &default_inst)?;

    if is_container && !crate::docker::project_name(&instance_name) {
        return Err(ApiError::bad_request(
            "use a lowercase Compose instance name starting with a letter or number",
        ));
    }
    let mut extra_env = BTreeMap::new();
    let mut compose_override = None;
    let mut saved_compose = String::new();

    if is_container {
        extra_env = super::config::container_env(
            &state,
            &install_action,
            &req.advanced,
            &mut params,
            &instance_name,
        )?;

        if req.advanced.edit_compose {
            validate_compose_yaml(&req.docker_compose)
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
            saved_compose = req.docker_compose.clone();
            compose_override = Some(req.docker_compose);
        }
    }

    let mut prepared = prepare_action(&package, &install_action, version, &params)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let (dir, _) = runner::app_paths(&state, &package, None).map_err(ApiError::bad_request)?;
    runner::check_runtime(&package)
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

    let Some(task_id) = runner::queue::install(
        &state.db,
        &package,
        &instance_name,
        &prepared.selected_version,
    )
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
                advanced: req.advanced,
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

fn sanitize_instance_name(raw: &str, fallback: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(fallback.to_string());
    }
    if trimmed.starts_with('.')
        || trimmed.len() > 64
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(ApiError::bad_request(
            "use up to 64 letters, digits, hyphens, underscores or dots, without a leading dot",
        ));
    }
    Ok(trimmed.to_string())
}
