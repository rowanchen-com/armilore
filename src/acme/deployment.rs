//! Initial bindings are explicit and consumed on success. Later renewals follow the
//! live website configuration, so moving a site to another certificate is permanent.
use super::orders::stage;
use crate::sites::{apply, nginx::SiteOptions};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(crate) struct Selection {
    id: i64,
    revision: i64,
    replace_certificate: Option<i64>,
}

#[derive(Serialize, Deserialize)]
struct Target {
    id: i64,
    domain: String,
    aliases: Vec<String>,
    previous: Option<i64>,
}

impl Target {
    fn capture(site: &apply::Site) -> Result<Self> {
        ensure!(
            site.enabled && site.custom_config.is_empty(),
            "{} is disabled or uses a custom configuration",
            site.primary_domain
        );
        let mut options = SiteOptions::parse(&site.spec, &site.primary_domain, &site.site_type)?;
        options.aliases.sort_unstable();
        Ok(Self {
            id: site.id,
            domain: site.primary_domain.clone(),
            aliases: options.aliases,
            previous: options.certificate_id,
        })
    }
}

/// Validate the selection against the same database snapshot as order creation.
pub(crate) fn plan(c: &Connection, selection: &[Selection], names: &[String]) -> Result<String> {
    ensure!(selection.len() <= 32, "select up to 32 websites at once");
    // A wildcard covers exactly one label. The actual PEM is checked again by apply_site.
    let covers = |domain: &str| {
        names.iter().any(|name| {
            name == domain
                || domain
                    .split_once('.')
                    .is_some_and(|(_, suffix)| name.strip_prefix("*.") == Some(suffix))
        })
    };
    let mut targets = Vec::new();
    for item in selection {
        let site = apply::read_site(c, item.id)?.context("selected website no longer exists")?;
        let target = Target::capture(&site)?;
        ensure!(
            site.revision == item.revision && item.replace_certificate == target.previous,
            "{} changed, refresh before requesting a certificate",
            target.domain
        );
        ensure!(
            covers(&target.domain) && target.aliases.iter().all(|a| covers(a)),
            "certificate must include all domains of {}",
            target.domain
        );
        ensure!(
            !targets.iter().any(|t: &Target| t.id == item.id),
            "duplicate website"
        );
        targets.push(target);
    }
    Ok(serde_json::to_string(&targets)?)
}

async fn apply_target(
    state: &AppState,
    id: i64,
    requested: Option<&Target>,
    certificate: i64,
    task: i64,
) -> Result<()> {
    let site = apply::fetch_site(state, id)?.context("website was removed")?;
    stage(state, task, "site", &site.primary_domain);
    ensure!(
        site.custom_config.is_empty(),
        "custom Nginx configuration requires manual certificate deployment"
    );
    if let Some(target) = requested {
        // HTTP-01 can update the site's revision itself. Recheck the binding and
        // domain set and keep all unrelated changes made during validation.
        let current = Target::capture(&site)?;
        ensure!(
            current.domain == target.domain
                && current.aliases == target.aliases
                && (current.previous == target.previous || current.previous == Some(certificate)),
            "domains or certificate changed after selection"
        );
    }
    apply::deploy_certificate(state, &site, certificate)
        .await
        .map_err(anyhow::Error::msg)?;
    Ok(())
}

pub(super) async fn deploy(
    state: &AppState,
    order: i64,
    certificate: i64,
    task: i64,
) -> Result<usize> {
    let _site_lock = apply::lock().await;
    let targets = state.db.with_conn(|c| {
        let pending: String = c.query_row(
            "SELECT pending_sites FROM acme_orders WHERE id=?1 AND certificate_id=?2 AND last_task_id=?3 AND status='deploying'",
            params![order, certificate, task], |r| r.get(0))?;
        // A retry should not touch sites that already applied this exact certificate.
        let mut stmt = c.prepare(
            "SELECT w.id,w.primary_domain FROM websites w
             JOIN certificates cert ON cert.id=?1
             LEFT JOIN website_applications a ON a.website_id=w.id
             WHERE w.enabled=1 AND json_extract(w.spec_json,'$.certificate_id')=?1
               AND (coalesce(a.status,'')<>'applied' OR coalesce(a.certificate_fingerprint,'')<>cert.fingerprint
                    OR cert.fingerprint='')"
        )?;
        let rows = stmt.query_map([certificate], |r| Ok((r.get::<_,i64>(0)?, (r.get::<_,String>(1)?, None))))?;
        let mut targets = rows.collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
        for site in serde_json::from_str::<Vec<Target>>(&pending)? {
            targets.insert(site.id, (site.domain.clone(), Some(site)));
        }
        Ok(targets)
    })?;
    let count = targets.len();
    let mut errors = Vec::new();
    for (id, (domain, requested)) in targets {
        if let Err(err) = apply_target(state, id, requested.as_ref(), certificate, task).await {
            errors.push(format!("{domain}: {err:#}"));
            continue;
        }
        stage(state, task, "applied", &domain);
        if requested.is_some() {
            state.db.with_conn(|c| {
                c.execute(
                    "UPDATE acme_orders SET pending_sites=(
                        SELECT json_group_array(json(value)) FROM json_each(pending_sites) WHERE json_extract(value,'$.id')<>?2
                    ) WHERE id=?1 AND last_task_id=?3",
                    params![order, id, task],
                )?;
                Ok(())
            })?;
        }
    }
    drop(_site_lock);
    if let Err(e) = crate::tls::publish::run(state, certificate, task).await {
        errors.push(e.to_string());
    }
    match crate::tls::panel::renew(state, certificate).await {
        Ok(true) => stage(state, task, "applied", "panel"),
        Ok(false) => {}
        Err(err) => errors.push(format!("panel: {err:#}")),
    }
    ensure!(
        errors.is_empty(),
        "certificate saved, deployment failed: {}",
        errors.join(", ")
    );
    Ok(count)
}
