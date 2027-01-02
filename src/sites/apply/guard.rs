//! Migrate existing, unmodified redirects once. Subsequent switches only
//! change the shared HTTP map in the engine's own transaction.
use super::{
    NginxPaths, SiteOptions, fetch_site, prepare_redirects, prepare_site, read_owned_config,
    write_atomic,
};
use crate::{sites::nginx::listeners::Plan, state::AppState};
use anyhow::{Context, Result, ensure};
use std::path::PathBuf;

pub(super) fn has_redirect_map(paths: &NginxPaths) -> bool {
    let path = paths.conf.with_file_name("armilore-http.conf");
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 65536)
        && std::fs::read_to_string(path).is_ok_and(|s| {
            s.lines()
                .any(|line| line.starts_with("map $host $armilore_custom_port_redirect "))
        })
}

pub(crate) struct Redirects(Vec<(PathBuf, Vec<u8>)>);

/// Retire the per-location timeout only on exact legacy renderings. The
/// workbench includes these writes in the engine's validation and rollback.
pub(crate) fn prepare_proxy_timeouts(
    state: &AppState,
    provider: &str,
    id: i64,
) -> Result<Vec<(PathBuf, String, String)>> {
    let ids = state.db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM websites WHERE provider=?1
             AND json_extract(spec_json,'$.provider_install_id')=?2
             AND site_type='proxy' AND custom_config=''",
        )?;
        let rows = stmt.query_map(rusqlite::params![provider, id], |row| row.get::<_, i64>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut changes = Vec::new();
    for site_id in ids {
        let site = fetch_site(state, site_id)?.context("missing website")?;
        let paths = site.paths(state)?;
        let Ok((Some(old), _)) = read_owned_config(&paths, site_id, &site.site_type) else {
            continue;
        };
        let Ok(prepared) = prepare_site(state, &site) else {
            continue;
        };
        // Keep the site's current redirect form, even during an engine upgrade.
        if let Some(new) = std::iter::once(&prepared.config)
            .chain(prepared.before_redirect_map.as_ref())
            .find(|config| prepared.matches_old_timeout(config, &old))
        {
            changes.push((prepared.config_path, String::from_utf8(old)?, new.clone()));
        }
    }
    Ok(changes)
}

impl Redirects {
    pub(crate) fn commit(mut self) {
        self.0.clear();
    }
}

impl Drop for Redirects {
    fn drop(&mut self) {
        for (path, old) in self.0.drain(..).rev() {
            if let Err(err) = write_atomic(&path, &old) {
                tracing::error!(
                    "failed to restore {} after guard change: {err}",
                    path.display()
                );
            }
        }
    }
}

/// Caller holds the package, website and Docker locks through the engine check
/// and reload. Keep custom vhosts under their owner's control.
pub(crate) fn prepare_guard_redirects(
    state: &AppState,
    provider: &str,
    id: i64,
    default_tls: bool,
    custom_port: bool,
) -> Result<Redirects> {
    let mut changes = Redirects(Vec::new());
    if !default_tls && !custom_port {
        return Ok(changes);
    }
    let ids = state.db.with_conn(|c|{
        let mut stmt=c.prepare("SELECT id FROM websites WHERE provider=?1
            AND json_extract(spec_json,'$.provider_install_id')=?2 AND site_type!='stream' AND custom_config=''
            AND ((enabled=1 AND json_extract(spec_json,'$.default_server')=1)
               OR json_extract(spec_json,'$.force_https')=1)")?;
        let rows = stmt.query_map(rusqlite::params![provider,id],|row| row.get::<_,i64>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for site_id in ids {
        let site = fetch_site(state, site_id)?.context("missing website")?;
        let opts = SiteOptions::parse(&site.spec, &site.primary_domain, &site.site_type)?;
        let plan = Plan::from_options(&opts)?;
        ensure!(
            !(default_tls && site.enabled && opts.default_server && plan.listens(443)),
            "default HTTPS site {} already owns port 443",
            site.primary_domain
        );
        if !custom_port
            || !opts.force_https
            || !plan.listens(443)
            || !plan.ports().any(|p| p != 80 && p != 443)
        {
            continue;
        }
        let paths = site.paths(state)?;
        let (bytes, _) =
            read_owned_config(&paths, site_id, &site.site_type).map_err(anyhow::Error::msg)?;
        let Some(old) = bytes else { continue };
        let updated = prepare_redirects(state, &site, Some(true)).map_err(anyhow::Error::msg)?;
        if updated.config.as_bytes() == old {
            continue;
        }
        if updated.before_redirect_map.is_none() {
            continue;
        }
        ensure!(
            updated.matches_content(&old),
            "review modified redirects for {}",
            site.primary_domain
        );
        ensure!(
            has_redirect_map(&paths),
            "reload the web engine before enabling custom HTTPS redirects"
        );
        write_atomic(&updated.config_path, updated.config.as_bytes())?;
        changes.0.push((updated.config_path, old));
    }
    Ok(changes)
}
