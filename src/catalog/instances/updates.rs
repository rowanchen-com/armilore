//! Resolve the release list separately from installed controls. Only the upgrade
//! action may come from a different bundle than the running instance.
use super::inventory::Record;
use crate::catalog::{
    CachedManifest, compatibility, types::AvailableUpdate, version_subdirectory,
    versions::recommended_release,
};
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
        let parallel = version_subdirectory(&item.actions, version).is_some();
        let update = live.filter(|m| {
            m.raw.deployment == *deployment
                && m.fastcgi_socket() == self.fastcgi_socket
                && (!parallel || m.supports_version_rebuild(version))
        });
        let releases = update.unwrap_or(installed);
        let raw = &releases.raw;
        let scope = &raw.lifecycle;
        let scoped = !scope.upgrade_scope.is_empty();
        let container = deployment == "container";
        let current = if container {
            self.params.get("tag").unwrap_or(version)
        } else {
            version
        };
        item.versions.clone_from(&releases.versions);
        if scoped {
            item.versions
                .retain(|target| scope.permits_upgrade(current, target));
        }
        item.latest_version = if parallel {
            version.clone()
        } else if scoped {
            item.versions.first().unwrap_or(version).clone()
        } else {
            raw.version.clone()
        };

        item.actions.retain(|action| action.id != "upgrade");
        if update.is_some()
            && raw.compatibility.unavailable(host).is_none()
            && (!scoped || !item.versions.is_empty())
            && let Some(action) = raw.actions.iter().find(|a| a.id == "upgrade")
        {
            item.actions.push(action.clone());
        }
        compatibility::resolve_options(&mut item.actions, host);
        let Some(upgrade) = item.actions.iter().find(|a| a.id == "upgrade") else {
            return;
        };
        item.build_profile = upgrade.saved_build_profile(&self.params);
        item.supports_upgrade_backup = container
            && update.is_some_and(|m| {
                m.raw
                    .capabilities
                    .iter()
                    .any(|cap| cap == "container.upgrade_backup")
            });
        if parallel || item.unavailable.is_some() || current != version {
            return;
        }
        item.update =
            recommended_release(current, &raw.version, &raw.actions, &item.versions, scope).map(
                |version| AvailableUpdate {
                    current: current.clone(),
                    version: version.to_owned(),
                    ignored: self.ignored_update == version,
                    batch: upgrade.can_reuse_upgrade(&self.params, self.edit_compose),
                },
            );
    }
}
