//! Route handlers, one module per API domain. A handler extracts the request, declares its
//! auth policy with an extractor, calls the domain module and shapes the JSON response.

pub mod acme;
pub mod apps;
pub mod auth;
pub mod backups;
pub mod certificates;
pub mod containers;
pub mod databases;
pub mod files;
pub mod firewall;
pub mod inputs;
pub mod logs;
pub mod mcp;
pub mod members;
pub mod metrics;
pub mod monitor;
pub mod nodes;
pub mod notifications;
pub mod panel;
mod scan;
pub mod schedules;
pub mod system;
pub mod tasks;
pub mod terminal;
pub mod tokens;
pub mod websites;

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    axum::Router::new()
        .merge(panel::routes())
        .merge(auth::routes())
        .merge(monitor::routes())
        .merge(system::routes())
        .merge(apps::routes())
        .merge(databases::routes())
        .merge(tasks::routes())
        .merge(schedules::routes())
        .merge(websites::routes())
        .merge(logs::routes())
        .merge(metrics::routes())
        .merge(acme::routes())
        .merge(certificates::routes())
        .merge(files::routes())
        .merge(inputs::routes())
        .merge(terminal::routes())
        .merge(nodes::routes())
        .merge(containers::routes())
        .merge(notifications::routes())
        .merge(backups::routes())
        .merge(firewall::routes())
        .merge(members::routes())
        .merge(tokens::routes())
        .merge(mcp::routes())
}

/// A disconnected HTTP client must not cancel a host mutation halfway through
/// its verification, audit or rollback. Keep the resource locks in the task.
async fn finish_change<T: Send + 'static>(
    change: impl Future<Output = Result<T, super::error::ApiError>> + Send + 'static,
) -> Result<T, super::error::ApiError> {
    tokio::spawn(change)
        .await
        .map_err(|err| super::error::ApiError::internal(format!("operation interrupted: {err}")))?
}
