//! Reconstruct the editable settings of one installed instance.
use crate::catalog::{
    CatalogService, ContainerAdvancedConfig, InstalledAppConfig, probe, resolve_install_dir,
};
use anyhow::Result;
use std::collections::BTreeMap;

impl CatalogService {
    pub fn load_installed_config(&self, install_id: i64) -> Result<Option<InstalledAppConfig>> {
        let row = self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id, package, name, deployment, version, params_json, advanced_json,
                        compose_yaml, web_ui, service_status, installed_at,
                        last_probed_at, fastcgi_socket, bundle_digest
                        FROM app_installs WHERE id = ?1",
            )?;
            let mut rows = stmt.query([install_id])?;
            if let Some(r) = rows.next()? {
                Ok(Some((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, i64>(11)?,
                    r.get::<_, String>(12)?,
                    r.get::<_, String>(13)?,
                )))
            } else {
                Ok(None)
            }
        })?;
        let Some((
            id,
            pkg_id,
            instance_name,
            deployment,
            version,
            params_json,
            advanced_json,
            compose_yaml,
            web_ui,
            service_status,
            installed_at,
            last_probed_at,
            fastcgi_socket,
            digest,
        )) = row
        else {
            return Ok(None);
        };

        // Every installed instance points to one verified content-addressed bundle.
        let bundle_dir = self.verified_dir(&pkg_id, &digest)?;
        let manifest = Self::checked_manifest(&pkg_id, &bundle_dir)?;
        let app_name = manifest.raw.name.clone();
        anyhow::ensure!(
            manifest.raw.deployment == deployment,
            "installation does not match the retained recipe"
        );
        let kind = manifest.raw.kind.clone();

        // These values drive action paths and container settings. A corrupt
        // record must stop the operation instead of silently turning into an
        // empty configuration that could target the wrong directory.
        let params: BTreeMap<String, String> = serde_json::from_str(&params_json)?;
        let advanced: ContainerAdvancedConfig = serde_json::from_str(&advanced_json)?;

        let raw_compose = if crate::catalog::valid_release_version(&version) {
            super::snapshots::read_file(
                &bundle_dir
                    .join("versions")
                    .join(&version)
                    .join("docker-compose.yml"),
                256 * 1024,
            )
            .ok()
            .and_then(|data| String::from_utf8(data).ok())
            .unwrap_or_default()
        } else {
            String::new()
        };
        let docker_compose = if !compose_yaml.trim().is_empty() {
            compose_yaml
        } else {
            raw_compose.clone()
        };
        let root_str = self.root_dir.to_string_lossy().replace('\\', "/");
        let install_dir = resolve_install_dir(&root_str, &instance_name);
        let image = crate::catalog::releases::Release::read(&bundle_dir, &version)
            .map(|release| release.image)
            .unwrap_or_default();
        let custom_layer = !fastcgi_socket.is_empty()
            && super::inventory::instance_directory(&self.root_dir, &instance_name)
                .and_then(|dir| super::snapshots::read_file(&dir.join(".env"), 256 * 1024).ok())
                .is_some_and(|body| {
                    String::from_utf8_lossy(&body).lines().any(|line| {
                        line.strip_prefix("ARMILORE_PIE_PACKAGES=")
                            .is_some_and(|v| !v.trim().is_empty())
                    })
                });

        Ok(Some(InstalledAppConfig {
            image,
            custom_layer,
            fastcgi_socket,
            install_id: id,
            id: pkg_id,
            name: app_name,
            instance_name,
            kind,
            deployment,
            version,
            service_status: probe::visible_status(&service_status, last_probed_at),
            installed_at,
            install_dir,
            web_ui,
            params,
            advanced,
            docker_compose,
            raw_compose,
        }))
    }
}
