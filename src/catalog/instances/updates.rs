//! Use live releases for upgrades and reviewed rebuilds, installed controls otherwise.
use super::inventory::Record;
use crate::catalog::{CachedManifest, types::AvailableUpdate, versions::recommended_release};
use crate::host::distro::DistroProfile;

impl Record {
    pub(super) fn resolve_updates(
        &mut self,
        installed: &CachedManifest,
        live: Option<&CachedManifest>,
        host: &DistroProfile,
    ) {
        let item = &mut self.view;
        let deployment = &item.deployment;
        let version = &item.version;
        let update = live.filter(|m| {
            m.raw.deployment == *deployment && m.fastcgi_socket() == self.fastcgi_socket
        });
        let releases = update.unwrap_or(installed);
        let raw = &releases.raw;
        let scope = &raw.lifecycle;
        item.upgrade_scope.clone_from(&scope.upgrade_scope);
        let scoped = !scope.upgrade_scope.is_empty();
        let current = self.params.get("tag").unwrap_or(version);
        item.versions.clone_from(&releases.versions);
        if scoped {
            item.versions
                .retain(|target| scope.permits_upgrade(current, target));
        }
        item.latest_version = if scoped {
            item.versions.first().unwrap_or(version).clone()
        } else {
            raw.version.clone()
        };

        item.actions.retain(|action| action.id != "upgrade");
        // Even a cached recipe from before the rebuild policy must not
        // advertise an in-place or batch upgrade for a FastCGI runtime.
        if !self.fastcgi_socket.is_empty() {
            if update.is_none()
                || scope.upgrade_scope != "series"
                || raw.actions.iter().any(|a| a.id == "upgrade")
                || !raw.actions.iter().any(|a| a.id == "rebuild")
                || raw.compatibility.unavailable(host).is_some()
                || current != version
            {
                item.latest_version.clone_from(version);
                item.versions = vec![version.clone()];
            }
            return;
        }
        if update.is_some()
            && raw.compatibility.unavailable(host).is_none()
            && (!scoped || !item.versions.is_empty())
            && let Some(action) = raw.actions.iter().find(|a| a.id == "upgrade")
        {
            item.actions.push(action.clone());
        }
        let Some(upgrade) = item.actions.iter().find(|a| a.id == "upgrade") else {
            return;
        };
        item.supports_upgrade_backup = update.is_some_and(|m| {
            m.raw
                .capabilities
                .iter()
                .any(|cap| cap == "container.upgrade_backup")
        });
        if item.unavailable.is_some() || current != version {
            return;
        }
        item.update =
            recommended_release(current, &raw.version, &raw.actions, &item.versions, scope).map(
                |version| AvailableUpdate {
                    current: current.clone(),
                    version: version.to_owned(),
                    ignored: self.ignored_update == version,
                    batch: upgrade.can_reuse_upgrade(self.edit_compose),
                },
            );
    }
}
