//! Transactional apply to the selected Compose web engine. The config is written atomically
//! and the `sites-enabled` link updated; then `nginx -t` and `nginx -s reload` run, and any
//! failure restores the previous files. The outcome is recorded in `website_applications`.

mod auth_file;
mod certificates;
pub(crate) use certificates::replace_certificate;
mod config_files;
mod guard;
pub(crate) use guard::{prepare_guard_redirects, prepare_proxy_timeouts, protect_fastcgi_status};
mod inventory;
pub(crate) use inventory::check_provider_sites;
pub(crate) mod http_challenge;
pub(crate) mod project;
mod review;
pub(crate) use review::{ConfigView, ExpectedConfig, inspect_config, review_change};
mod isolation;
mod rotation;
mod runtime;
pub(crate) use rotation::rotate;
#[cfg(test)]
tokio::task_local! { pub(crate) static TEST_DOCKER: std::path::PathBuf; }
mod sockets;
mod worker;

use crate::catalog::fastcgi;
use crate::sites::nginx::{
    self, NginxPaths, NginxSiteRender, SiteOptions, config_file_name_for, render_site,
};
use crate::state::AppState;
use config_files::{
    read_owned_config, remove_existing_file, rollback_site, set_site_enabled, write_atomic,
};
use jiff::Timestamp;
use runtime::{NginxRuntime, check_included, nginx_runtime, run_nginx};
use rusqlite::params;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tokio::sync::OwnedMutexGuard;

/// Serializes every website and Nginx config mutation through the unified `ops` lock registry.
pub async fn lock() -> OwnedMutexGuard<()> {
    crate::ops::lock_resource("website").await
}

pub(crate) async fn worker_group(paths: &NginxPaths) -> Result<u32, String> {
    let runtime = nginx_runtime(paths).await?;
    runtime::effective_config(&runtime, true)
        .await?
        .group
        .filter(|n| *n != 0)
        .ok_or("missing web worker group".into())
}

/// A row of the `websites` table, as the apply needs it.
#[derive(Debug, Clone)]
pub struct Site {
    pub(crate) id: i64,
    pub(crate) group_id: Option<i64>,
    pub(crate) revision: i64,
    pub(crate) custom_config: String,
    pub(crate) name: String,
    pub(crate) remark: String,
    pub primary_domain: String,
    pub provider: String,
    pub(crate) site_type: String,
    pub enabled: bool,
    pub(crate) spec: Value,
}

impl Site {
    pub(crate) fn in_maintenance(&self) -> bool {
        self.spec["maintenance"]["enabled"]
            .as_bool()
            .unwrap_or(false)
    }

    fn for_publication(&self) -> std::borrow::Cow<'_, Self> {
        if self.site_type == "php"
            && self.custom_config.is_empty()
            && self.spec["page_cache"]["enabled"] == true
        {
            return std::borrow::Cow::Owned(self.with_fresh_page_cache());
        }
        std::borrow::Cow::Borrowed(self)
    }

    fn with_fresh_page_cache(&self) -> Self {
        let mut updated = self.clone();
        // The committed revision increments in the same transaction as spec_json.
        // The workbench can therefore render the exact key before publication.
        updated.spec["page_cache"]["generation"] = self.revision.saturating_add(1).into();
        updated
    }

    pub fn paths(&self, state: &AppState) -> anyhow::Result<NginxPaths> {
        super::engine::managed_paths(
            state,
            &self.provider,
            self.spec["provider_install_id"]
                .as_i64()
                .ok_or_else(|| anyhow::anyhow!("missing website provider instance"))?,
        )
    }
}

pub struct ApplyReport {
    pub config_path: String,
    pub applied_at: i64,
}

struct PreparedSite {
    config: String,
    before_redirect_map: Option<String>,
    config_path: PathBuf,
    enabled_path: PathBuf,
    paths: NginxPaths,
    docroot: PathBuf,
    site_type: String,
    socket: Option<fastcgi::Endpoint>,
    listeners: Option<sockets::Listeners>,
    enabled: bool,
    page_cache: bool,
    proxy_cache: bool,
}

impl PreparedSite {
    // Older generated proxy sites had a fixed read timeout. Only recognize
    // that exact old rendering, never ignore unrelated edits to the file.
    fn matches_content(&self, content: &[u8]) -> bool {
        std::iter::once(self.config.as_str())
            .chain(self.before_redirect_map.as_deref())
            .any(|config| {
                config.as_bytes() == content
                    || self.matches_old_timeout(config, content)
                    || self.matches_before_status_guard(config, content)
            })
    }

    fn matches_before_status_guard(&self, config: &str, content: &[u8]) -> bool {
        let line = nginx::FPM_STATUS_GUARD;
        self.site_type == "php"
            && config.len() == content.len() + line.len()
            && config.split_once(line).is_some_and(|(before, after)| {
                content.starts_with(before.as_bytes()) && content.ends_with(after.as_bytes())
            })
    }

    fn matches_old_timeout(&self, config: &str, content: &[u8]) -> bool {
        const HEADER: &str = "        proxy_set_header X-Forwarded-Proto $scheme;\n";
        const LEGACY: &str = "        proxy_read_timeout 60s;\n";
        self.site_type == "proxy"
            && content.len() == config.len() + LEGACY.len()
            && config.rsplit_once(HEADER).is_some_and(|(before, after)| {
                format!("{before}{HEADER}{LEGACY}{after}").as_bytes() == content
            })
    }

    fn can_refresh_cache(&self, site: &Site, disk: Option<&[u8]>, linked: bool) -> bool {
        self.page_cache
            && self.enabled
            && site.custom_config.is_empty()
            && linked
            && disk.is_some_and(|content| self.matches_content(content))
    }
}

pub fn fetch_site(state: &AppState, id: i64) -> anyhow::Result<Option<Site>> {
    state.db.with_conn(|c| read_site(c, id))
}

pub(crate) fn read_site(c: &rusqlite::Connection, id: i64) -> anyhow::Result<Option<Site>> {
    let mut stmt = c.prepare(
            "SELECT id, primary_domain, provider, site_type, enabled, spec_json, name, remark,revision,custom_config,group_id
                 FROM websites WHERE id = ?1",
        )?;
    let mut rows = stmt.query([id])?;
    if let Some(r) = rows.next()? {
        let spec_raw: String = r.get(5)?;
        Ok(Some(Site {
            id: r.get(0)?,
            primary_domain: r.get(1)?,
            provider: r.get(2)?,
            site_type: r.get(3)?,
            enabled: r.get::<_, i64>(4)? != 0,
            spec: serde_json::from_str(&spec_raw)?,
            name: r.get(6)?,
            remark: r.get(7)?,
            revision: r.get(8)?,
            custom_config: r.get(9)?,
            group_id: r.get(10)?,
        }))
    } else {
        Ok(None)
    }
}

/// The Nginx config the site would get, without writing anything.
pub(crate) fn render_managed(state: &AppState, site: &Site) -> Result<String, String> {
    prepare_site(state, site).map(|p| p.config)
}

pub fn render(state: &AppState, site: &Site) -> Result<String, String> {
    if site.custom_config.is_empty() {
        return render_managed(state, site);
    }
    let paths = site.paths(state).map_err(|e| e.to_string())?;
    let (bytes, _) = read_owned_config(&paths, site.id, &site.site_type)?;
    custom_content(site, bytes.as_deref())
}

fn custom_content(site: &Site, bytes: Option<&[u8]>) -> Result<String, String> {
    let raw = bytes
        .ok_or("manual Nginx configuration missing; restore the file or confirm regeneration")?;
    if crate::auth::sha256_hex(raw) != site.custom_config {
        return Err("manual Nginx configuration changed on disk; reopen the editor".into());
    }
    String::from_utf8(raw.to_vec()).map_err(|e| e.to_string())
}

enum ApplyIntent {
    Save(Option<ExpectedConfig>),
    RefreshCache(String),
    BindCertificate(String),
    DeployCertificate(i64),
}

/// Applies the site and records the result. Errors are cut to 2000 characters.
pub async fn apply_site(state: &AppState, site: &Site) -> Result<ApplyReport, String> {
    apply_website_change(state, site, None).await
}

pub(crate) async fn apply_website_change(
    state: &AppState,
    site: &Site,
    expected: Option<ExpectedConfig>,
) -> Result<ApplyReport, String> {
    apply_checked(state, &site.for_publication(), ApplyIntent::Save(expected)).await
}

/// Change only this site's key namespace. Existing files age out through the
/// Nginx cache manager. Do not unlink files being read by live workers.
pub(crate) async fn refresh_page_cache(
    state: &AppState,
    site: &Site,
    expected: String,
) -> Result<ApplyReport, String> {
    attempt_apply(state, site, ApplyIntent::RefreshCache(expected)).await
}

/// Check the exact leaf selected for this batch against the pair about to be published.
pub(crate) async fn bind_certificate(
    state: &AppState,
    site: &Site,
    fingerprint: &str,
) -> Result<ApplyReport, String> {
    apply_checked(
        state,
        site,
        ApplyIntent::BindCertificate(fingerprint.to_owned()),
    )
    .await
}

pub(crate) async fn deploy_certificate(
    state: &AppState,
    site: &Site,
    certificate: i64,
) -> Result<ApplyReport, String> {
    apply_checked(state, site, ApplyIntent::DeployCertificate(certificate)).await
}

async fn apply_checked(
    state: &AppState,
    site: &Site,
    intent: ApplyIntent,
) -> Result<ApplyReport, String> {
    match attempt_apply(state, site, intent).await {
        Ok(report) => Ok(report),
        Err(err) => {
            let message = truncate_text(&err, 2000);
            tracing::warn!(site_id = site.id, reason = %message, "website application failed");
            if let Err(mark_err) = record_error(state, site.id, &message) {
                return Err(format!("{message}; cannot record failure: {mark_err}"));
            }
            Err(message)
        }
    }
}

/// Removes the site's config and enabled link, then tests and reloads Nginx if a file was
/// removed or the site had been applied. On failure the site is marked `error` and the
/// message, cut to 2000 characters, is returned.
pub async fn remove_site(state: &AppState, site: &Site) -> Result<(), String> {
    cleanup_site_files(state, site).await.map_err(|err| {
        let message = truncate_text(&err, 2000);
        match record_error(state, site.id, &message) {
            Ok(()) => message,
            Err(e) => format!("{message}; cannot record failure: {e}"),
        }
    })
}

pub(crate) fn record_error(state: &AppState, id: i64, message: &str) -> anyhow::Result<()> {
    state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO website_applications (website_id,status,last_error,updated_at)
             VALUES (?1,'error',?2,?3)
             ON CONFLICT(website_id) DO UPDATE SET status='error',
                last_error=excluded.last_error, updated_at=excluded.updated_at",
            params![id, message, Timestamp::now().as_second()],
        )?;
        Ok(())
    })
}

// Never hold a SQLite transaction over filesystem operations or process waits.
// Only commit the proposed definition and its applied status together.
fn commit_application(
    state: &AppState,
    site: &Site,
    report: &ApplyReport,
    fingerprint: &str,
) -> anyhow::Result<()> {
    let mut spec = site.spec.clone();
    if site.enabled
        && !site.in_maintenance()
        && let Some(object) = spec.as_object_mut()
    {
        object.remove("initial_pages");
    }
    state.db.with_conn(|c|{
        let tx=c.unchecked_transaction()?;
        // Move the schedule with its site, without changing unrelated jobs
        // which happen to use the same target string.
        tx.execute(
            "UPDATE schedules SET target=?2,enabled=CASE WHEN ?3 THEN 0 ELSE enabled END
             WHERE action='object_backup' AND backup_scope='website' AND website_id=?1
               AND (target<>?2 OR (?3 AND enabled=1))",
            params![site.id, site.primary_domain, matches!(site.site_type.as_str(), "proxy" | "stream")],
        )?;
        let rows=tx.execute(
            "UPDATE websites SET name=?1, primary_domain=?2, provider=?3, site_type=?4,
                enabled=?5, remark=?6, spec_json=?7, updated_at=?8,custom_config=?10,revision=revision+1 WHERE id=?9 AND revision=?11",
            params![site.name,site.primary_domain,site.provider,site.site_type,site.enabled,
                site.remark, serde_json::to_string(&spec)?,report.applied_at,site.id,site.custom_config,site.revision],
        )?;
        anyhow::ensure!(rows==1,"site disappeared during apply");
        tx.execute(
            "INSERT INTO website_applications (website_id,status,config_path,last_error,applied_at,updated_at,certificate_fingerprint)
             VALUES (?1,'applied',?2,'',?3,?3,?4)
             ON CONFLICT(website_id) DO UPDATE SET status='applied',config_path=excluded.config_path,
                last_error='',applied_at=excluded.applied_at,updated_at=excluded.updated_at,
                certificate_fingerprint=excluded.certificate_fingerprint",
            params![site.id,report.config_path,report.applied_at,fingerprint],
        )?;
        tx.commit()?;
        Ok(())
    })
}

fn prepare_site(state: &AppState, site: &Site) -> Result<PreparedSite, String> {
    prepare_redirects(state, site, None)
}

fn prepare_redirects(
    state: &AppState,
    site: &Site,
    redirect_map: Option<bool>,
) -> Result<PreparedSite, String> {
    let site_type = nginx::normalize_site_type(&site.site_type).map_err(|err| err.to_string())?;
    let domain = if site_type == "stream" {
        nginx::normalize_stream_name(&site.primary_domain)
    } else {
        nginx::normalize_site_domain(&site.primary_domain)
    }
    .map_err(|err| err.to_string())?;
    let paths = site.paths(state).map_err(|err| err.to_string())?;
    let default_docroot = paths
        .site_dir
        .join(crate::sites::nginx::site_folder(&domain));
    let mut docroot = if site_type == "stream" {
        PathBuf::new()
    } else {
        nginx::resolve_docroot(
            site.spec.get("root").and_then(Value::as_str),
            &default_docroot,
        )
        .map_err(|err| err.to_string())?
    };
    if site_type != "stream" && (!docroot.starts_with(&paths.site_dir) || docroot == paths.site_dir)
    {
        return Err("site root must be inside the panel sites directory".into());
    }
    let upstream = if site_type == "proxy" {
        let raw = site
            .spec
            .get("proxy_pass")
            .and_then(Value::as_str)
            .ok_or("proxy_pass is required")?;
        Some(nginx::normalize_upstream(raw).map_err(|err| err.to_string())?)
    } else {
        None
    };
    let mut opts =
        SiteOptions::parse(&site.spec, &domain, &site_type).map_err(|e| e.to_string())?;
    opts.redirect_map =
        opts.force_https && redirect_map.unwrap_or_else(|| guard::has_redirect_map(&paths));
    let socket = if site_type == "php" && !opts.maintenance.enabled {
        Some(
            fastcgi::socket_for(state, &opts.php, Some(opts.fastcgi_pool.as_str()))
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    docroot = if site_type != "stream" && !opts.run_dir.is_empty() {
        docroot.join(&opts.run_dir)
    } else {
        docroot
    };
    let render = |opts: &SiteOptions| {
        render_site(
            &NginxSiteRender {
                id: site.id,
                domain: &domain,
                site_type: &site_type,
                docroot: &docroot,
                upstream: upstream.as_deref(),
                paths: &paths,
            },
            opts,
            socket.as_ref().map(|endpoint| endpoint.path.as_path()),
        )
        .map_err(|err| err.to_string())
    };
    let config = render(&opts)?;
    // Installing the shared map does not rewrite existing virtual hosts.
    // Accept only the exact prior rendering when reviewing an upgraded site.
    let before_redirect_map = if opts.redirect_map && config.contains("$armilore_redirect_port_") {
        opts.redirect_map = false;
        Some(render(&opts)?)
    } else {
        None
    };
    let file = config_file_name_for(site.id, &site_type);
    Ok(PreparedSite {
        config,
        before_redirect_map,
        config_path: paths.available.join(&file),
        enabled_path: paths.enabled.join(&file),
        docroot,
        page_cache: opts.active_cache(&site_type).is_some(),
        proxy_cache: opts.proxy_cache_enabled(),
        socket,
        listeners: sockets::Listeners::for_site(&opts, &site_type, paths.listeners)
            .map_err(|err| err.to_string())?,
        site_type,
        enabled: site.enabled,
        paths,
    })
}

async fn restore_after_reload(
    prepared: &PreparedSite,
    old_config: Option<&[u8]>,
    old_enabled: bool,
    runtime: Option<&NginxRuntime>,
    cause: String,
) -> String {
    if let Err(e) = rollback_site(prepared, old_config, old_enabled) {
        return format!("{cause}; rollback failed: {e}");
    }
    if let Some(runtime) = runtime {
        if let Err(e) = run_nginx(runtime, true).await {
            return format!("{cause}; restored configuration rejected: {e}");
        }
        if let Err(e) = run_nginx(runtime, false).await {
            return format!("{cause}; cannot reload restored configuration: {e}");
        }
    }
    cause
}

/// Check service availability and verify the current main configuration before
/// creating a database, copying website data or writing a new site record.
pub(crate) async fn check_new_engine(
    state: &AppState,
    kind: &str,
    binding: &super::engine::Binding,
) -> anyhow::Result<()> {
    super::engine::require_running(state, kind, Some(binding)).await?;
    inventory::verify(state, binding).await?;
    Ok(())
}

/// Validate the site before issuing any external CREATE statements. Publish
/// rechecks the same inputs because sockets and files can change in between.
pub(crate) async fn check_before_provision(state: &AppState, site: &Site) -> Result<(), String> {
    let prepared = prepare_site(state, site)?;
    checked_runtime(state, site, &prepared).await?;
    let binding = super::engine::Binding {
        package: site.provider.clone(),
        install_id: site.spec["provider_install_id"]
            .as_i64()
            .ok_or("missing website provider instance")?,
    };
    check_new_engine(state, &prepared.site_type, &binding)
        .await
        .map_err(|e| e.to_string())?;
    certificate_files(state, site)?;
    Ok(())
}

async fn checked_runtime(
    state: &AppState,
    site: &Site,
    prepared: &PreparedSite,
) -> Result<NginxRuntime, String> {
    nginx::listeners::check_active(state, site, prepared.paths.listeners)
        .map_err(|e| e.to_string())?;
    let runtime = nginx_runtime(&prepared.paths).await?;
    if prepared.enabled
        && site.custom_config.is_empty()
        && let Some(ports) = &prepared.listeners
    {
        ports.check(&runtime, false).await?;
    }
    if nginx::uses_directory(&prepared.site_type, site.spec["root"].as_str()) && prepared.enabled {
        for path in prepared
            .docroot
            .ancestors()
            .take_while(|p| *p != prepared.paths.site_dir.as_path())
        {
            if path.exists() && !path.is_dir() {
                return Err(format!(
                    "site directory is not a directory: {}",
                    path.display()
                ));
            }
            if path.is_symlink() {
                return Err(format!(
                    "site directory cannot be a symlink: {}",
                    path.display()
                ));
            }
        }
    }

    if prepared.enabled
        && let Some(socket) = &prepared.socket
    {
        socket.check().await.map_err(|e| e.to_string())?;
    }
    Ok(runtime)
}

fn certificate_files(state: &AppState, site: &Site) -> Result<Option<CertificateFiles>, String> {
    let mut cert_files = None;
    if site.enabled
        && let Some(id) = site.spec["certificate_id"].as_i64()
    {
        let (cert, key, valid) = state
            .db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT cert_pem,key_pem,not_before<=?2 AND ?2<not_after
                         FROM certificates WHERE id=?1",
                    params![id, Timestamp::now().as_second()],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, bool>(2)?,
                        ))
                    },
                )?)
            })
            .map_err(|_| "certificate not found".to_owned())?;
        if !valid {
            return Err("certificate is not currently valid".into());
        }
        let names = site.domains()?;
        let fingerprint =
            crate::tls::check_site_pair(&cert, &key, &names).map_err(|e| e.to_string())?;
        cert_files = Some(CertificateFiles {
            id,
            key,
            cert,
            fingerprint,
        });
    }
    Ok(cert_files)
}

async fn attempt_apply(
    state: &AppState,
    site: &Site,
    intent: ApplyIntent,
) -> Result<ApplyReport, String> {
    let mut prepared = prepare_site(state, site)?;
    let (old_config, old_enabled) = read_owned_config(&prepared.paths, site.id, &site.site_type)?;
    let mode = match &intent {
        ApplyIntent::Save(_) => Publication::Website,
        ApplyIntent::RefreshCache(_) => Publication::Cache,
        _ => Publication::Certificate,
    };
    let mut updated;
    let site = match intent {
        ApplyIntent::BindCertificate(_) => {
            if !site.enabled || !site.custom_config.is_empty() {
                return Err("batch certificate binding requires an enabled managed site".into());
            }
            site
        }
        ApplyIntent::Save(ref expected) => {
            if let Some(expected) = expected {
                review::check_revision(old_config.as_deref(), old_enabled, &expected.revision)?;
            } else if site.custom_config.is_empty()
                && let Some(content) = old_config.as_deref()
            {
                let previous = fetch_site(state, site.id)
                    .map_err(|e| e.to_string())?
                    .ok_or("site removed before apply")?;
                if !matches_managed(state, &previous, content) {
                    return Err("Nginx configuration has local changes; review in the website workbench first".into());
                }
            }
            if !site.custom_config.is_empty() {
                prepared.config = custom_content(site, old_config.as_deref())?;
            }
            site
        }
        ApplyIntent::RefreshCache(ref expected) => {
            if !prepared.can_refresh_cache(site, old_config.as_deref(), old_enabled)
                || review::disk_revision(old_config.as_deref(), old_enabled) != *expected
            {
                return Err("page cache is inactive or the managed configuration changed".into());
            }
            updated = site.with_fresh_page_cache();
            prepared = prepare_site(state, &updated)?;
            &updated
        }
        ApplyIntent::DeployCertificate(id) => {
            // A background worker must not replace external edits, including ones
            // that kept the Armilore header. publish() rechecks these same bytes.
            let current = old_config
                .as_deref()
                .ok_or("apply the site before deploying a certificate")?;
            if !site.enabled
                || !old_enabled
                || !site.custom_config.is_empty()
                || !prepared.matches_content(current)
            {
                return Err("site configuration changed or is disabled. Review it before deploying a certificate".into());
            }
            updated = site.clone();
            updated.spec["certificate_id"] = id.into();
            prepared = prepare_site(state, &updated)?;
            &updated
        }
    };
    let cert_files = certificate_files(state, site)?;
    if let ApplyIntent::BindCertificate(expected) = &intent
        && cert_files
            .as_ref()
            .is_none_or(|files| &files.fingerprint != expected)
    {
        return Err("certificate changed; review the current certificate before deploying".into());
    }
    if let ApplyIntent::Save(Some(expected)) = &intent
        && let Some(plan) = expected.plan.as_deref()
    {
        review::check_plan(&prepared, cert_files.as_ref(), plan)?;
    }
    let runtime = checked_runtime(state, site, &prepared).await?;

    for dir in [
        &prepared.paths.available,
        &prepared.paths.enabled,
        &prepared.paths.logs,
    ] {
        fs::create_dir_all(dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    }
    if nginx::uses_directory(&prepared.site_type, site.spec["root"].as_str())
        && prepared.enabled
        && !site.in_maintenance()
    {
        if !site.spec["subsite_parent_id"].is_null() && !prepared.docroot.is_dir() {
            return Err("selected subsite directory is missing".into());
        }
        fs::create_dir_all(&prepared.docroot).map_err(|err| {
            format!(
                "cannot create site root {}: {err}",
                prepared.docroot.display()
            )
        })?;
    }

    publish(
        state,
        site,
        &prepared,
        (old_config, old_enabled),
        &runtime,
        cert_files,
        mode,
    )
    .await
}

pub(crate) fn actual_config(state: &AppState, site: &Site) -> Result<Option<Vec<u8>>, String> {
    let paths = site.paths(state).map_err(|e| e.to_string())?;
    Ok(read_owned_config(&paths, site.id, &site.site_type)?.0)
}

pub(super) async fn publish_raw(
    state: &AppState,
    site: &Site,
    body: String,
    expected: &str,
) -> Result<String, String> {
    if site.in_maintenance() {
        return Err("exit maintenance mode before editing or restoring Nginx configuration".into());
    }
    let mut prepared = prepare_site(state, site)?;
    let (old_config, old_enabled) = read_owned_config(&prepared.paths, site.id, &site.site_type)?;
    review::check_revision(old_config.as_deref(), old_enabled, expected)?;
    let runtime = nginx_runtime(&prepared.paths).await?;
    for dir in [
        &prepared.paths.logs,
        &prepared.paths.available,
        &prepared.paths.enabled,
    ] {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let updated = site.raw_candidate(state, &prepared.config, &body)?;
    let certificate = if updated.custom_config.is_empty() {
        certificate_files(state, &updated)?
    } else {
        None
    };
    prepared.config = body;
    let report = publish(
        state,
        &updated,
        &prepared,
        (old_config, old_enabled),
        &runtime,
        certificate,
        Publication::Website,
    )
    .await?;
    Ok(report.config_path)
}

struct CertificateFiles {
    id: i64,
    key: String,
    cert: String,
    fingerprint: String,
}

#[derive(PartialEq)]
enum Publication {
    Website,
    Certificate,
    Cache,
}

async fn publish(
    state: &AppState,
    site: &Site,
    prepared: &PreparedSite,
    (old_config, old_enabled): (Option<Vec<u8>>, bool),
    runtime: &NginxRuntime,
    cert: Option<CertificateFiles>,
    mode: Publication,
) -> Result<ApplyReport, String> {
    if mode == Publication::Website {
        site.check_project().await?;
    }
    let keep_snapshot = mode != Publication::Cache;
    if prepared.proxy_cache && site.custom_config.is_empty() && prepared.enabled {
        super::page_cache::prepare_directory(&prepared.paths, site.id, true)
            .map_err(|e| e.to_string())?;
    }
    if prepared.page_cache && site.custom_config.is_empty() && prepared.enabled {
        super::page_cache::prepare_directory(&prepared.paths, site.id, false)
            .map_err(|err| format!("cannot prepare the site cache: {err}"))?;
    }
    let mut writes: Vec<(PathBuf, Vec<u8>)> = Vec::new();
    let mut applied_fingerprint = String::new();
    if let Some(CertificateFiles {
        id,
        key,
        cert,
        fingerprint,
    }) = cert
    {
        if site.custom_config.is_empty() {
            applied_fingerprint = fingerprint;
        }
        let root = state.layout.site_cert_dir();
        if root.is_symlink() {
            return Err("invalid site certificate directory".into());
        }
        let key_path = root.join(format!("site-{id}.key"));
        crate::tls::restrict_existing_key(&key_path).map_err(|e| e.to_string())?;
        writes.push((key_path, key.into_bytes()));
        writes.push((root.join(format!("site-{id}.pem")), cert.into_bytes()));
    }
    // A raw edit can restore the exact generated configuration. Never rewrite
    // passwords for a hand-written configuration with its own auth directives.
    let auth = if site.custom_config.is_empty() && !site.in_maintenance() {
        let opts = SiteOptions::parse(&site.spec, &site.primary_domain, &site.site_type)
            .map_err(|e| e.to_string())?;
        opts.basic_auth
            .enabled
            .then(|| format!("{}\n", opts.basic_auth.htpasswd_entry.trim()))
    } else {
        None
    };
    let snapshot = site_snapshot_path(state, site.id);
    if snapshot.parent().is_some_and(|p| p.is_symlink()) || state.layout.recovery_dir.is_symlink() {
        return Err("invalid website snapshot directory".into());
    }
    if keep_snapshot
        && let Some(old) = old_config
            .as_ref()
            .filter(|v| v.as_slice() != prepared.config.as_bytes())
    {
        let previous = fetch_site(state, site.id)
            .map_err(|e| e.to_string())?
            .ok_or("website removed during apply")?;
        // Keep the last real vhost for rollback, never a temporary 503 response.
        if !previous.in_maintenance() {
            // A manual disk edit may predate opening the workbench, so the
            // request's config revision alone cannot establish ownership.
            if site.in_maintenance() && !matches_managed(state, &previous, old) {
                return Err(
                    "review and regenerate the modified Nginx configuration before maintenance"
                        .into(),
                );
            }
            writes.push((snapshot, old.clone()));
        }
    }
    if prepared.site_type == "stream"
        && prepared.enabled
        && let Some(main_config) = runtime::stream_context_update(&prepared.paths)?
    {
        writes.push((prepared.paths.conf.clone(), main_config));
    }
    let paths = writes.iter().map(|(p, _)| p.as_path()).collect::<Vec<_>>();
    let mut side = crate::ops::FileBackup::capture_optional(&paths).map_err(|e| e.to_string())?;
    let mut auth_backup = None;
    let mut changed = false;
    let mut sent = false;
    let result = async {
        let files = writes
            .iter()
            .map(|(p, b)| (p.as_path(), b.as_slice()))
            .collect::<Vec<_>>();
        side.apply_writes(&files)
            .map_err(|e| format!("cannot prepare site files: {e}"))?;
        let (current, linked) = read_owned_config(&prepared.paths, site.id, &site.site_type)?;
        if current != old_config || linked != old_enabled {
            return Err("Nginx configuration changed during apply".into());
        }
        let content = prepared.config.as_bytes();
        write_atomic(&prepared.config_path, content).map_err(|e| e.to_string())?;
        changed = true;
        if old_enabled != prepared.enabled {
            set_site_enabled(prepared, prepared.enabled).map_err(|e| e.to_string())?;
        }
        run_nginx(runtime, true).await?;
        let group = check_included(runtime, prepared, auth.is_some()).await?;
        if let Some(entry) = auth {
            auth_backup = Some(
                auth_file::publish(&prepared.paths.auth_dir, site.id, &entry, group)
                    .map_err(|e| format!("cannot publish site credentials: {e}"))?,
            );
        }
        let pages = if !matches!(prepared.site_type.as_str(), "proxy" | "stream")
            && site.spec["initial_pages"] == true
            && prepared.enabled
            && site.custom_config.is_empty()
            && !site.in_maintenance()
            && let Some(index) = super::defaults::Page::index(
                &site.site_type,
                site.spec["indexes"].as_str().unwrap_or(""),
            ) {
            Some(
                super::defaults::InitialPages::create(
                    &state.db,
                    &prepared.paths.site_dir,
                    &prepared.docroot,
                    index,
                )
                .map_err(|e| format!("cannot initialize website pages: {e:#}"))?,
            )
        } else {
            None
        };
        let isolation = if mode == Publication::Website && site.custom_config.is_empty() {
            Some(
                isolation::Change::stage(state, site)
                    .map_err(|e| format!("cannot prepare .user.ini: {e:#}"))?,
            )
        } else {
            None
        };
        sent = true;
        run_nginx(runtime, false).await?;
        // Keep the old vhost recoverable until the selected service answers
        // with the public Host header after reload. No database commit yet.
        if mode == Publication::Website {
            if prepared.enabled
                && site.custom_config.is_empty()
                && let Some(ports) = &prepared.listeners
            {
                ports.check(runtime, true).await?;
            }
            site.check_project()
                .await
                .map_err(|e| format!("project check failed after reload: {e}"))?;
        }
        let report = ApplyReport {
            config_path: prepared.config_path.to_string_lossy().to_string(),
            applied_at: Timestamp::now().as_second(),
        };
        commit_application(state, site, &report, &applied_fingerprint)
            .map_err(|e| format!("cannot commit website: {e}"))?;
        if let Some(pages) = pages {
            pages.commit();
        }
        if let Some(change) = isolation {
            change.commit();
        }
        Ok::<_, String>(report)
    }
    .await;
    match result {
        Ok(report) => {
            if site.custom_config.is_empty() && (!prepared.enabled || !prepared.proxy_cache) {
                super::page_cache::retire(&prepared.paths, site.id, old_config.as_deref(), true)
                    .await;
            }
            if site.custom_config.is_empty() && (!prepared.enabled || !prepared.page_cache) {
                super::page_cache::retire(&prepared.paths, site.id, old_config.as_deref(), false)
                    .await;
            }
            Ok(report)
        }
        Err(mut issue) => {
            if let Some(backup) = auth_backup
                && let Err(e) = backup.rollback()
            {
                issue.push_str(&format!("; site credentials rollback failed: {e}"));
            }
            if let Err(e) = side.rollback() {
                issue.push_str(&format!("; companion file rollback failed: {e}"));
            }
            if changed {
                issue = restore_after_reload(
                    prepared,
                    old_config.as_deref(),
                    old_enabled,
                    sent.then_some(runtime),
                    issue,
                )
                .await;
            }
            Err(issue)
        }
    }
}

pub(crate) fn matches_managed(state: &AppState, site: &Site, content: &[u8]) -> bool {
    site.custom_config.is_empty()
        && prepare_site(state, site).is_ok_and(|prepared| prepared.matches_content(content))
}

/// Do not require a still-valid PHP runtime, certificate or upstream to delete a broken site.
async fn cleanup_site_files(state: &AppState, site: &Site) -> Result<(), String> {
    let paths = site.paths(state).map_err(|err| err.to_string())?;
    let file = config_file_name_for(site.id, &site.site_type);
    let prepared = PreparedSite {
        config: String::new(),
        before_redirect_map: None,
        config_path: paths.available.join(&file),
        enabled_path: paths.enabled.join(&file),
        paths,
        docroot: PathBuf::new(),
        site_type: site.site_type.clone(),
        socket: None,
        listeners: None,
        enabled: false,
        page_cache: false,
        proxy_cache: false,
    };
    let (old_config, old_enabled) = read_owned_config(&prepared.paths, site.id, &site.site_type)?;
    let previously_live=site.enabled && state.db.with_conn(|c| {
        Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM website_applications WHERE website_id=?1 AND applied_at>0)",[site.id],|r|r.get::<_,bool>(0))?)
    }).map_err(|e|e.to_string())?;
    let needs_reload =
        old_enabled || previously_live || (old_config.is_some() && prepared.paths.present());
    let runtime = if needs_reload {
        Some(nginx_runtime(&prepared.paths).await?)
    } else {
        None
    };
    let mut reloaded = false;
    let removed = async {
        if old_enabled {
            remove_existing_file(&prepared.enabled_path).map_err(|e| e.to_string())?;
        }
        if old_config.is_some() {
            remove_existing_file(&prepared.config_path).map_err(|e| e.to_string())?;
        }
        if let Some(runtime) = &runtime {
            run_nginx(runtime, true).await?;
            check_included(runtime, &prepared, false).await?;
            reloaded = true;
            run_nginx(runtime, false).await?;
        }
        state
            .db
            .with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                tx.execute(
                    "DELETE FROM website_applications WHERE website_id=?1",
                    [site.id],
                )?;
                tx.execute(
                    "UPDATE schedules SET enabled=0 WHERE id IN (SELECT schedule_id FROM schedule_site_targets WHERE website_id=?1)
                        AND NOT EXISTS(SELECT 1 FROM schedule_site_targets t WHERE t.schedule_id=schedules.id AND t.website_id IS NOT ?1)",[site.id])?;
                tx.execute("DELETE FROM schedule_site_targets WHERE website_id=?1",[site.id])?;
                tx.execute(
                    "UPDATE schedules SET enabled=0 WHERE action='object_backup'
                     AND backup_scope='website' AND website_id=?1 AND enabled=1",
                    [site.id],
                )?;
                tx.execute(
                    "DELETE FROM settings WHERE key='website.favorite.'||?1",
                    [site.id],
                )?;
                let rows = tx.execute("DELETE FROM websites WHERE id=?1", [site.id])?;
                anyhow::ensure!(rows == 1, "site disappeared during deletion");
                tx.commit()?;
                Ok(())
            })
            .map_err(|err| err.to_string())
    }
    .await;
    if let Err(cause) = removed {
        return Err(restore_after_reload(
            &prepared,
            old_config.as_deref(),
            old_enabled,
            runtime.as_ref().filter(|_| reloaded),
            cause,
        )
        .await);
    }
    isolation::remove_previous(state, site);
    super::page_cache::retire(&prepared.paths, site.id, old_config.as_deref(), true).await;
    super::page_cache::retire(&prepared.paths, site.id, old_config.as_deref(), false).await;
    for path in [
        site_snapshot_path(state, site.id),
        prepared
            .paths
            .auth_dir
            .join(format!("site-{}.htpasswd", site.id)),
    ] {
        if path
            .ancestors()
            .skip(1)
            .take_while(|p| *p != state.layout.root.as_path())
            .any(|p| p.is_symlink())
        {
            continue;
        }
        if let Err(e) = remove_existing_file(&path) {
            tracing::warn!("unable to clean deleted site file {}: {e}", path.display());
        }
    }
    Ok(())
}

/// Snapshot path in `panel/recovery/sites/site-{id}.prev.conf`.
pub(crate) fn site_snapshot_path(state: &AppState, site_id: i64) -> PathBuf {
    state
        .layout
        .recovery_dir
        .join("sites")
        .join(format!("site-{site_id}.prev.conf"))
}

/// Keeps at most `max_chars` characters, marking a cut with `...`.
fn truncate_text(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    let cut = input
        .char_indices()
        .nth(max_chars)
        .map(|(idx, _)| idx)
        .unwrap_or(input.len());
    format!("{}...", &input[..cut])
}

pub(crate) async fn reload_engine(
    state: &AppState,
    package: &str,
    id: i64,
    paths: &NginxPaths,
) -> anyhow::Result<()> {
    let runtime = nginx_runtime(paths).await.map_err(anyhow::Error::msg)?;
    runtime::run_nginx(&runtime, true)
        .await
        .map_err(anyhow::Error::msg)?;
    check_provider_sites(state, package, id).await?;
    runtime::run_nginx(&runtime, false)
        .await
        .map_err(anyhow::Error::msg)
}
