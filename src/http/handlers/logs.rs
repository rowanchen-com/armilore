//! Full-stack Logs & Audit Center:
//! 1. Panel Logs: Operation audit, Panel sign-in (access) audit, Daily system logs, Task logs
//! 2. Host Logs: Linux `journalctl` (or Windows Event Log in dev environments)
//! 3. SSH Login Logs: Linux OpenSSH auth log parser + CSV export
//! 4. Website Logs: Nginx access & error log viewer, live tail, download, and truncate

mod common;
mod host;
mod panel;
mod ssh;
mod website;

pub use host::list_host_logs;
pub use panel::{
    clear_access_logs, clear_operation_logs, clear_system_log, clear_task_logs, get_system_logs,
    list_access_logs, list_operation_logs, list_task_logs,
};
pub use ssh::{export_ssh_logs, list_ssh_logs};
pub use website::{clear_website_log, get_website_logs};
