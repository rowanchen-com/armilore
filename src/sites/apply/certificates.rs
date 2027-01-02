//! An in-place replacement changes one shared pair, never the vhost files.
//! Validate every binding first, then test and reload once per web engine.

use super::{
    NginxPaths, config_file_name_for, custom_content, matches_managed, nginx_runtime,
    read_owned_config, read_site, run_nginx, runtime,
};
use crate::{
    ops::FileBackup,
    state::AppState,
    tls::{CertificatePair, check_site_pair},
};
use anyhow::{Context, Result, ensure};
use std::collections::BTreeMap;

pub(crate) async fn replace_certificate(
    state: &AppState,
    id: i64,
    pair: &CertificatePair,
    commit: impl FnOnce() -> Result<()>,
) -> Result<()> {
    // The caller holds the website lock across this entire operation. Do not
    // hold the database lock while waiting for container commands.
    let sites = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id FROM websites WHERE json_extract(spec_json,'$.certificate_id')=?1",
        )?;
        stmt.query_map([id], |r| r.get::<_, i64>(0))?
            .map(|row| read_site(c, row?)?.context("website was removed"))
            .collect::<Result<Vec<_>>>()
    })?;
    if sites.is_empty() {
        return commit();
    }
    pair.ensure_current()?;
    let mut names = Vec::new();
    let mut engines: BTreeMap<String, (NginxPaths, Vec<String>)> = BTreeMap::new();
    for site in &sites {
        names.extend(site.domains().map_err(anyhow::Error::msg)?);
        if !site.enabled {
            continue;
        }
        let paths = site.paths(state)?;
        let (config, linked) =
            read_owned_config(&paths, site.id, &site.site_type).map_err(anyhow::Error::msg)?;
        let content = config
            .as_deref()
            .context("apply the site before deploying a certificate")?;
        let current = if site.custom_config.is_empty() {
            matches_managed(state, site, content)
        } else {
            custom_content(site, Some(content)).is_ok()
        };
        ensure!(
            linked && current,
            "site configuration changed or is disabled. Review it before deploying a certificate"
        );
        engines
            .entry(paths.instance_name.clone())
            .or_insert_with(|| (paths, Vec::new()))
            .1
            .push(config_file_name_for(site.id, &site.site_type));
    }
    check_site_pair(&pair.cert_pem, &pair.key_pem, &names)?;
    let mut runtimes = Vec::new();
    for (paths, files) in engines.into_values() {
        let runtime = nginx_runtime(&paths).await.map_err(anyhow::Error::msg)?;
        runtimes.push((runtime, paths, files));
    }
    let root = state.layout.site_cert_dir();
    ensure!(!root.is_symlink(), "invalid site certificate directory");
    let cert = root.join(format!("site-{id}.pem"));
    let key = root.join(format!("site-{id}.key"));
    crate::tls::restrict_existing_key(&key)?;
    let mut backup = FileBackup::capture_optional(&[&cert, &key])?;
    let mut reloaded = 0;
    let result = async {
        backup.apply_writes(&[
            (&cert, pair.cert_pem.as_bytes()),
            (&key, pair.key_pem.as_bytes()),
        ])?;
        for (engine, paths, files) in &runtimes {
            run_nginx(engine, true).await.map_err(anyhow::Error::msg)?;
            let config = runtime::effective_config(engine, false)
                .await
                .map_err(anyhow::Error::msg)?;
            for file in files {
                config
                    .verify(&paths.enabled.join(file), &paths.available.join(file), true)
                    .map_err(anyhow::Error::msg)?;
            }
        }
        for (engine, _, _) in &runtimes {
            reloaded += 1;
            run_nginx(engine, false).await.map_err(anyhow::Error::msg)?;
        }
        commit()
    }
    .await;
    if let Err(error) = result {
        backup
            .rollback()
            .with_context(|| format!("could not restore website certificates after {error}"))?;
        let mut failures = Vec::new();
        for (engine, _, _) in runtimes.iter().take(reloaded) {
            if let Err(reason) = run_nginx(engine, false).await {
                failures.push(reason);
            }
        }
        ensure!(
            failures.is_empty(),
            "{error}; rollback reload failed: {}",
            failures.join(", ")
        );
        return Err(error);
    }
    Ok(())
}
