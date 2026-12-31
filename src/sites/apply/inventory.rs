//! Cross-check published vhosts before changing the whole web server.
//! The caller holds the website lock, so the snapshot stays valid through reload.
use super::{auth_file, runtime};
use crate::{
    sites::{engine, nginx::config_file_name_for},
    state::AppState,
};
use anyhow::{Context, Result, ensure};

struct PublishedSite {
    id: i64,
    install_id: i64,
    enabled: bool,
    site_type: String,
    uses_auth: bool,
}

fn published(state: &AppState, provider: &str) -> Result<Vec<PublishedSite>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT w.id, w.enabled, w.spec_json, w.custom_config='', w.site_type
             FROM websites w LEFT JOIN website_applications a ON a.website_id=w.id
             WHERE w.provider=?1 AND (w.enabled=0 OR a.applied_at>0)",
        )?;
        let mut rows = stmt.query([provider])?;
        let mut sites = Vec::new();
        while let Some(row) = rows.next()? {
            let spec: serde_json::Value = serde_json::from_str(&row.get::<_, String>(2)?)?;
            let enabled = row.get::<_, bool>(1)?;
            sites.push(PublishedSite {
                id: row.get(0)?,
                install_id: spec["provider_install_id"]
                    .as_i64()
                    .context("missing website provider instance")?,
                enabled,
                site_type: row.get(4)?,
                uses_auth: enabled
                    && row.get::<_, bool>(3)?
                    && spec["maintenance"]["enabled"] != true
                    && spec["basic_auth"]["enabled"] == true,
            });
        }
        Ok(sites)
    })
}

/// A syntactically valid main config may still have dropped every website,
/// re-enabled a paused one, or changed the group reading password files.
pub(crate) async fn check_provider_sites(
    state: &AppState,
    provider: &str,
    deployment: &str,
) -> Result<()> {
    if deployment != "standalone" {
        return Ok(());
    }
    verify(state, provider, None).await
}

pub(super) async fn verify(
    state: &AppState,
    provider: &str,
    provisioning: Option<&crate::sites::engine::Binding>,
) -> Result<()> {
    let sites = published(state, provider)?;
    // A test-and-reload workbench may belong to a runtime, not a web server.
    if provisioning.is_none() && sites.is_empty() {
        return Ok(());
    }
    let mut install_id = provisioning.map(|binding| binding.install_id);
    for id in sites.iter().map(|site| site.install_id) {
        ensure!(
            *install_id.get_or_insert(id) == id,
            "websites refer to different installations of {provider}"
        );
    }
    let paths = engine::managed_paths(
        state,
        provider,
        install_id.context("missing web server installation")?,
    )?;
    let runtime = runtime::nginx_runtime(&paths).map_err(anyhow::Error::msg)?;
    let worker = sites.iter().any(|s| s.uses_auth);
    let dump = runtime::effective_config(&runtime, worker)
        .await
        .map_err(anyhow::Error::msg)?;
    for site in sites {
        let file = config_file_name_for(site.id, &site.site_type);
        let enabled = paths.enabled.join(&file);
        let available = paths.available.join(&file);
        dump.verify(&enabled, &available, site.enabled)
            .map_err(anyhow::Error::msg)?;
        if site.enabled {
            ensure!(
                available.symlink_metadata().is_ok_and(|m| m.is_file())
                    && enabled.canonicalize()? == available.canonicalize()?,
                "site {} does not load its managed configuration",
                site.id
            );
        }
        if site.uses_auth
            && let Some(group) = dump.group
        {
            auth_file::check_worker(&paths.auth_dir, site.id, group)?;
        }
    }
    Ok(())
}
