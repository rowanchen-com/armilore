//! Route handlers, one module per API domain. A handler extracts the request, declares its
//! auth policy with an extractor, calls the domain module and shapes the JSON response.

pub mod acme;
pub mod apps;
pub mod auth;
pub mod backup_cloud;

/// A disconnected HTTP client must not cancel a host mutation halfway through
/// its verification, audit or rollback. Keep the resource locks in the task.
async fn finish_change(
    change: impl std::future::Future<Output = super::error::ApiResult> + Send + 'static,
) -> super::error::ApiResult {
    tokio::spawn(change)
        .await
        .map_err(|err| super::error::ApiError::internal(format!("operation interrupted: {err}")))?
}
pub mod backups;
pub mod certificates;
pub mod containers;
pub mod containers_exec;
pub mod databases;
pub mod databases_ops;
pub mod files;
pub mod files_advanced;
pub mod firewall;
pub mod host_toolbox;
pub mod logs;
pub mod mcp;
pub mod members;
pub mod monitor;
pub mod nodes;
pub mod nodes_agent;
pub mod nodes_terminal;
pub mod panel;
pub mod schedules;
pub mod system_ops;
pub mod tasks;
pub mod terminal;
pub mod tokens;
pub mod websites;
