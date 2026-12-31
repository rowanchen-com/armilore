//! Read-only inspection and publication checks shared by the website editors.
use super::{
    CertificateFiles, PreparedSite, Site, certificate_files, checked_runtime, config_file_name_for,
    prepare_site, read_owned_config,
};
use crate::auth::sha256_hex;
use crate::state::AppState;
use serde::Serialize;
use std::path::PathBuf;

pub(crate) struct ExpectedConfig {
    pub revision: String,
    pub plan: Option<String>,
}

pub(crate) struct ConfigView {
    pub content: String,
    pub path: PathBuf,
    pub revision: String,
    pub managed: bool,
    pub cache_refreshable: bool,
    pub on_disk: bool,
}

/// The enabled link and a missing file matter independently of the rendered text.
pub(super) fn disk_revision(bytes: Option<&[u8]>, linked: bool) -> String {
    let digest = bytes.map(sha256_hex).unwrap_or_else(|| "absent".into());
    format!("{}-{digest}", u8::from(linked))
}

pub(super) fn check_revision(
    bytes: Option<&[u8]>,
    linked: bool,
    expected: &str,
) -> Result<(), String> {
    if disk_revision(bytes, linked) != expected {
        return Err("Nginx configuration or enabled link changed; reopen before writing".into());
    }
    Ok(())
}

pub(crate) fn inspect_config(state: &AppState, site: &Site) -> Result<ConfigView, String> {
    let paths = site.paths(state).map_err(|err| err.to_string())?;
    let (disk, linked) = read_owned_config(&paths, site.id, &site.site_type)?;
    let revision = disk_revision(disk.as_deref(), linked);
    let on_disk = disk.is_some();
    // A missing PHP installation must not prevent an admin from seeing the
    // original file or selecting another runtime to repair the definition.
    let prepared = prepare_site(state, site);
    let cache_refreshable = prepared
        .as_ref()
        .is_ok_and(|p| p.can_refresh_cache(site, disk.as_deref(), linked));
    let managed = site.custom_config.is_empty()
        && disk.as_deref().is_none_or(|content| {
            prepared
                .as_ref()
                .is_ok_and(|p| p.config.as_bytes() == content)
        });
    let content = match disk {
        Some(bytes) => String::from_utf8(bytes).map_err(|e| e.to_string())?,
        None if managed => prepared
            .as_ref()
            .map(|p| p.config.clone())
            .unwrap_or_default(),
        None => String::new(),
    };
    let path = prepared
        .as_ref()
        .map(|item| item.config_path.clone())
        .unwrap_or_else(|_| {
            paths
                .available
                .join(config_file_name_for(site.id, &site.site_type))
        });
    Ok(ConfigView {
        content,
        path,
        revision,
        managed,
        cache_refreshable,
        on_disk,
    })
}

#[derive(Serialize)]
pub(crate) struct PublicationPlan {
    pub content: String,
    pub domains: Vec<String>,
    pub revision: String,
    pub path: PathBuf,
    pub enabled: bool,
    pub cache_active: bool,
}

impl Site {
    pub(super) fn domains(&self) -> Result<Vec<String>, String> {
        let mut names = vec![self.primary_domain.clone()];
        names.extend(
            super::SiteOptions::parse(&self.spec, &self.primary_domain, &self.site_type)
                .map_err(|e| e.to_string())?
                .aliases,
        );
        Ok(names)
    }
}

fn plan_revision(
    prepared: &PreparedSite,
    cert: Option<&CertificateFiles>,
) -> Result<String, String> {
    let bytes = serde_json::to_vec(&(
        &prepared.config_path,
        &prepared.config,
        prepared.enabled,
        cert.map(|pair| &pair.fingerprint),
    ))
    .map_err(|err| err.to_string())?;
    Ok(sha256_hex(bytes))
}

pub(super) fn check_plan(
    prepared: &PreparedSite,
    cert: Option<&CertificateFiles>,
    expected: &str,
) -> Result<(), String> {
    if plan_revision(prepared, cert)? != expected {
        return Err(
            "proposed configuration or certificate changed; review the changes again".into(),
        );
    }
    Ok(())
}

/// Do not write a staging vhost or run nginx -t against an unpublished document.
/// The real apply repeats these checks, then tests the complete effective configuration.
pub(crate) async fn review_change(
    state: &AppState,
    site: &Site,
) -> Result<PublicationPlan, String> {
    let candidate = site.for_publication();
    let prepared = prepare_site(state, &candidate)?;
    checked_runtime(state, &candidate, &prepared).await?;
    let cert = certificate_files(state, &candidate)?;
    Ok(PublicationPlan {
        domains: candidate.domains()?,
        revision: plan_revision(&prepared, cert.as_ref())?,
        content: prepared.config,
        path: prepared.config_path,
        enabled: prepared.enabled,
        cache_active: prepared.page_cache && prepared.enabled,
    })
}
