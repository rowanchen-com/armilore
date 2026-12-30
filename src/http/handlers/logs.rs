//! Full-stack Logs & Audit Center:
//! 1. Panel Logs: Operation audit, Panel sign-in (access) audit, Daily system logs, Task logs
//! 2. Host Logs: Linux `journalctl`
//! 3. SSH Login Logs: Linux OpenSSH auth log parser + CSV export
//! 4. Website Logs: Nginx access & error log viewer, live tail, download, and truncate

mod audit;
mod common;
mod host;
mod panel;
mod ssh;
mod tasks;
mod website;

pub use audit::{clear_access_logs, clear_operation_logs, list_access_logs, list_operation_logs};
pub use host::list_host_logs;
pub use panel::{clear_system_log, download_system_log, get_system_logs};
pub use ssh::{export_ssh_logs, list_ssh_logs};
pub use tasks::{clear_task_logs, list_task_logs};
pub use website::{clear_website_log, download_website_log, get_website_logs, website_logs};

pub(super) fn routes() -> axum::Router<crate::state::AppState> {
    use axum::routing::get;

    axum::Router::new()
        .route("/websites/{id}/logs/{kind}", get(website_logs))
        .route(
            "/logs/operations",
            get(list_operation_logs).delete(clear_operation_logs),
        )
        .route(
            "/logs/access",
            get(list_access_logs).delete(clear_access_logs),
        )
        .route(
            "/logs/system",
            get(get_system_logs).delete(clear_system_log),
        )
        .route("/logs/system/download", get(download_system_log))
        .route("/logs/tasks", get(list_task_logs).delete(clear_task_logs))
        .route("/logs/host", get(list_host_logs))
        .route("/logs/ssh", get(list_ssh_logs))
        .route("/logs/ssh/export", get(export_ssh_logs))
        .route(
            "/logs/websites",
            get(get_website_logs).delete(clear_website_log),
        )
        .route("/logs/websites/download", get(download_website_log))
}
