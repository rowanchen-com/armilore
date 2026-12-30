//! Installed instances are independent of store availability.
mod config;
mod dependencies;
mod inventory;
pub(crate) mod logs;
pub(crate) mod metrics;
mod records;
pub(crate) mod snapshots;
mod updates;

/// Acquire shared locks after the package lock, always in site then Docker order.
/// Without a manifest, either resource may be involved.
pub(crate) async fn deployment_locks(
    package: Option<&super::AppPackage>,
    lock_sites: bool,
) -> Vec<tokio::sync::OwnedMutexGuard<()>> {
    let mut guards = Vec::new();
    if lock_sites
        || package.is_none_or(|p| {
            super::web::is_server(&p.capabilities)
                || p.capabilities.iter().any(|c| c == "runtime.fastcgi")
        })
    {
        guards.push(crate::sites::apply::lock().await);
    }
    if package.is_none_or(super::AppPackage::needs_docker) {
        guards.push(crate::ops::lock_resource("docker").await);
    }
    guards
}
