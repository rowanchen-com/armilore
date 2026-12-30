//! Application store, installation, instance settings and lifecycle operations.

use crate::http::error::ApiError;

pub(crate) mod archives;
mod config;
pub(crate) mod history;
mod install;
mod logo;
mod operate;
mod preferences;
pub(crate) mod recipe;
pub(crate) mod selections;
mod store;
mod workbench;

use config::update_installed_config;
use install::install_app;
pub use logo::app_logo;
pub(super) use operate::enqueue_instance;
pub use operate::{OperateAppRequest, delete_check, operate_installed};
pub use preferences::{save_installed_order, set_installed_home};
pub use store::{
    app_guide, compose_template, get_installed_config, get_store_settings, host_limits, list_apps,
    list_installed, sync_app_store, update_store_settings,
};

pub(super) async fn read_catalog<T: Send + 'static>(
    read: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    crate::catalog::read_checkout(read).await?
}

fn action_checkout() -> Result<crate::catalog::CheckoutRead, ApiError> {
    crate::catalog::checkout_lock()
        .try_read()
        .map_err(|_| ApiError::conflict("application catalog is being updated"))
}

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::{get, post, put};

    axum::Router::new()
        .route("/apps", get(list_apps))
        .route("/apps/installed", get(list_installed))
        .route("/apps/installed/order", put(save_installed_order))
        .route("/apps/installed/{install_id}/home", put(set_installed_home))
        .route(
            "/apps/installed/{install_id}/update",
            put(preferences::set_update_ignored),
        )
        .route(
            "/apps/installed/{install_id}/project-backup",
            get(history::project_backup),
        )
        .route(
            "/apps/installed/{install_id}/upgrade-backup",
            get(history::upgrade_backup),
        )
        .route(
            "/apps/installed/{install_id}/rebuild",
            get(history::rebuild),
        )
        .route(
            "/apps/installed/{install_id}/rollback",
            get(history::rollback),
        )
        .route(
            "/apps/installed/{install_id}/snapshots",
            get(history::list).post(history::create),
        )
        .route(
            "/apps/installed/{install_id}/snapshots/{name}",
            get(history::preview),
        )
        .route("/config-snapshots", get(history::inventory))
        .route(
            "/config-snapshots/{package}/{install_id}/{name}",
            get(history::archive).delete(history::archive),
        )
        .route(
            "/apps/installed/{install_id}/config",
            get(get_installed_config).put(update_installed_config),
        )
        .route(
            "/apps/installed/{install_id}/delete-check",
            get(delete_check),
        )
        .route(
            "/apps/installed/{install_id}/recipe",
            get(recipe::plan).put(recipe::select),
        )
        .route("/apps/installed/{install_id}/archives", get(archives::list))
        .route(
            "/apps/installed/{install_id}/archives/download",
            get(archives::download),
        )
        .route(
            "/apps/installed/{install_id}/operate",
            post(operate_installed),
        )
        .route(
            "/apps/settings",
            get(get_store_settings).put(update_store_settings),
        )
        .route("/apps/sync", post(sync_app_store))
        .route("/apps/host-limits", get(host_limits))
        .route("/apps/{id}/logo", get(app_logo))
        .route("/apps/{id}/guide", get(app_guide))
        .route(
            "/apps/{id}/versions/{version}/compose",
            get(compose_template),
        )
        .route("/apps/{id}/install", post(install_app))
        .route(
            "/apps/{id}/selections/{field}",
            get(selections::list)
                .post(selections::save)
                .delete(selections::remove),
        )
        .merge(workbench::routes())
}
