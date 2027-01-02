//! Host information, settings, SSH, mounts and system services.

mod access;
pub mod accounts;
mod configuration;
pub mod daemons;
pub mod mounts;
pub mod settings;
pub mod ssh;
mod tools;

use crate::host::{distro, storage, systemd};
use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::state::AppState;
use axum::extract::Query;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::json;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{delete, get, post, put};

    axum::Router::new()
        .route(
            "/system/processes",
            get(tools::processes).post(tools::inspect),
        )
        .route("/system/connections", get(tools::connections))
        .route("/toolbox/utilities", post(tools::utility))
        .route("/toolbox/config", post(configuration::handle))
        .route(
            "/toolbox/ssh/access",
            get(access::view).post(access::perform),
        )
        .route("/system/distro", get(distro_info))
        .route("/system/storage", get(storage_inventory))
        .route("/system/storage/lvm", get(lvm_inventory))
        .route("/system/storage/smart", get(smart_inventory))
        .route(
            "/toolbox/accounts",
            get(accounts::list).post(accounts::create_user),
        )
        .route(
            "/toolbox/accounts/users/{name}/{action}",
            post(accounts::control_user),
        )
        .route("/toolbox/accounts/groups", post(accounts::create_group))
        .route(
            "/toolbox/accounts/groups/{name}",
            delete(accounts::delete_group),
        )
        .route(
            "/toolbox/ssh",
            get(ssh::get_ssh_toolbox).put(ssh::save_ssh_config),
        )
        .route("/toolbox/ssh/keys", post(ssh::add_ssh_key))
        .route("/toolbox/ssh/keys/{index}", delete(ssh::delete_ssh_key))
        .route(
            "/toolbox/host",
            get(settings::get_host_toolbox).put(settings::save_host_toolbox),
        )
        .route("/toolbox/time/zones", get(settings::timezones))
        .route("/toolbox/time/sync", post(settings::sync_host_time))
        .route(
            "/toolbox/daemons/{name}/limits",
            put(daemons::save_daemon_limits),
        )
        .route("/toolbox/daemons/{name}", put(daemons::update_daemon))
        .route("/toolbox/projects/resolve", post(daemons::resolve_source))
        .route(
            "/toolbox/daemons/{name}/health",
            post(daemons::project_health),
        )
        .route("/toolbox/swap", post(mounts::configure_swap))
        .route(
            "/toolbox/fstab",
            get(mounts::list_fstab)
                .put(mounts::set_mount)
                .post(mounts::save_fstab)
                .delete(mounts::delete_fstab),
        )
        .route(
            "/toolbox/daemons",
            get(daemons::list_daemons).post(daemons::create_daemon),
        )
        .route(
            "/toolbox/daemons/{name}/{action}",
            post(daemons::control_daemon),
        )
        .route("/toolbox/system-services", get(list_system_services))
        .route(
            "/toolbox/system-services/{unit}/{action}",
            post(control_system_service),
        )
}

pub async fn distro_info(_: AdminUser) -> ApiResult {
    ok_json(distro::detect())
}

pub async fn storage_inventory(_: AdminUser) -> ApiResult {
    ok_json(storage::inventory().await?)
}

pub async fn lvm_inventory(_: AdminUser) -> ApiResult {
    ok_json(storage::lvm::inventory().await)
}

#[derive(Deserialize)]
pub struct SmartQuery {
    device: String,
}

pub async fn smart_inventory(_: AdminUser, Query(query): Query<SmartQuery>) -> ApiResult {
    ok_json(storage::smart::inspect(&query.device).await?)
}

pub async fn list_system_services(_: AdminUser) -> ApiResult {
    let services = systemd::inventory().await?;
    ok_value(json!({ "services": services }))
}

pub async fn control_system_service(
    State(state): State<AppState>,
    axum::extract::Path((_entrance, unit, action)): axum::extract::Path<(String, String, String)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    if !matches!(
        action.as_str(),
        "start" | "stop" | "restart" | "reload" | "enable" | "disable"
    ) {
        return Err(ApiError::bad_request("invalid service action"));
    }
    let ip = client_ip(&headers);
    super::finish_change(async move {
        crate::ops::run_audited(
            &state.db,
            "system",
            crate::ops::Audit {
                scope: "system",
                action: &action,
                target: &unit,
                actor: &user.username,
                ip: &ip,
            },
            || systemd::control(&unit, &action),
        )
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "unit": unit, "action": action }))
    })
    .await
}
