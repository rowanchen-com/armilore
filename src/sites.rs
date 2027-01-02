//! Websites served by installed web providers: validated presets
//! ([`presets`]), config validation and rendering ([`nginx`]), and transactional apply
//! with automatic rollback ([`apply`]).

pub mod apply;
pub(crate) mod defaults;
pub(crate) mod engine;
mod limits;
pub(crate) mod maintenance;
pub mod nginx;
mod page_cache;
pub mod presets;
pub(crate) mod redirects;
pub mod workbench;

/// Site references are bound to installed instances even when the store is offline.
pub(crate) fn dependent_domains(
    db: &crate::db::Database,
    cfg: &crate::catalog::InstalledAppConfig,
) -> anyhow::Result<Vec<String>> {
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT w.primary_domain FROM websites w
             JOIN app_installs i ON i.id=?1 AND i.package=?2
             WHERE (w.provider=i.package AND json_extract(w.spec_json,'$.provider_install_id')=i.id)
                OR (w.site_type='php' AND json_extract(w.spec_json,'$.php')=i.fastcgi_binding)
                OR (w.site_type='proxy' AND json_extract(w.spec_json,'$.deployment_target_key')
                    GLOB ('app:' || i.id || ':*'))
             ORDER BY w.primary_domain",
        )?;
        let rows = stmt.query_map(rusqlite::params![cfg.install_id, cfg.id], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
}
