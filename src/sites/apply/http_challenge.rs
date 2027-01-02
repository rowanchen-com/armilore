//! Check the active HTTP-01 route without rewriting a site's configuration.
use super::{fetch_site, lock, read_owned_config};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};

pub(crate) async fn verify(state: &AppState, domains: &[String]) -> Result<()> {
    let _guard = lock().await;
    let ids = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "WITH requested AS (SELECT value FROM json_each(?1))
             SELECT id FROM websites w WHERE w.enabled=1 AND
             (w.primary_domain IN requested OR EXISTS(
               SELECT 1 FROM json_each(w.spec_json,'$.aliases') a WHERE a.value IN requested))",
        )?;
        let rows = stmt.query_map([serde_json::to_string(domains)?], |r| r.get::<_, i64>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for id in ids {
        let site = fetch_site(state, id)?.context("ACME website has been removed")?;
        ensure!(
            site.site_type != "stream",
            "HTTP-01 is unavailable for stream sites"
        );
        let paths = site.paths(state)?;
        if site.custom_config.is_empty() {
            let opts =
                super::SiteOptions::parse(&site.spec, &site.primary_domain, &site.site_type)?;
            let plan = crate::sites::nginx::listeners::Plan::for_engine(&opts, paths.listeners)?;
            for domain in std::iter::once(&site.primary_domain).chain(&opts.aliases) {
                if domains.contains(domain) {
                    ensure!(
                        plan.listens_http(&opts, domain, 80),
                        "HTTP-01 requires port 80 on {domain}. Add an HTTP binding or use DNS-01"
                    );
                }
            }
        }
        let (current, enabled) =
            read_owned_config(&paths, id, &site.site_type).map_err(anyhow::Error::msg)?;
        let current = current.filter(|_| enabled).with_context(|| {
            format!(
                "apply the configuration for {} before HTTP-01 validation",
                site.primary_domain
            )
        })?;
        let expected = format!("root {};", paths.acme_webroot.display());
        ensure!(
            std::str::from_utf8(&current)?
                .lines()
                .any(|line| line.trim() == expected),
            "configure the HTTP-01 challenge root for {} as {} or use DNS-01",
            site.primary_domain,
            paths.acme_webroot.display()
        );
    }
    Ok(())
}
