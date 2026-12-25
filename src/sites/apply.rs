//! Transactional apply of a website to the managed Nginx. The config is written atomically
//! and the `sites-enabled` link updated; then `nginx -t` and `nginx -s reload` run, and any
//! failure restores the previous files. The outcome is recorded in `website_applications`.
//! Dev mode and Windows write the files but skip Nginx.

use crate::sites::nginx::{self, NginxPaths, NginxSiteRender, config_file_name, render_nginx_site};
use crate::state::AppState;
use chrono::Utc;
use rusqlite::params;
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::{Mutex, MutexGuard};

const NGINX_CMD_TIMEOUT: Duration = Duration::from_secs(20);

/// Serializes every website mutation in this process. The SPA also has a per-tab busy flag,
/// but several tabs or API clients still need a server lock so an apply cannot race a
/// delete or another toggle.
static WEBSITE_APPLY_LOCK: Mutex<()> = Mutex::const_new(());

pub async fn lock() -> MutexGuard<'static, ()> {
    WEBSITE_APPLY_LOCK.lock().await
}

/// A row of the `websites` table, as the apply needs it.
#[derive(Debug, Clone)]
pub struct Site {
    id: i64,
    pub primary_domain: String,
    pub provider: String,
    site_type: String,
    pub enabled: bool,
    spec: Value,
}

pub struct ApplyReport {
    pub config_path: String,
    pub applied_at: i64,
}

struct PreparedSite {
    config: String,
    config_path: PathBuf,
    enabled_path: PathBuf,
    paths: NginxPaths,
    docroot: PathBuf,
    site_type: String,
    enabled: bool,
}

#[derive(Debug, Clone)]
struct NginxRuntime {
    home: PathBuf,
    conf: PathBuf,
    bin: PathBuf,
}

pub fn fetch_site(state: &AppState, id: i64) -> anyhow::Result<Option<Site>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, primary_domain, provider, site_type, enabled, spec_json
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
                spec: serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({})),
            }))
        } else {
            Ok(None)
        }
    })
}

/// The Nginx config the site would get, without writing anything.
pub fn render(state: &AppState, site: &Site) -> Result<String, String> {
    prepare_site(state, site).map(|prepared| prepared.config)
}

/// Applies the site and records the result. Errors are cut to 2000 characters.
pub async fn apply_site(state: &AppState, site: &Site) -> Result<ApplyReport, String> {
    match attempt_apply(state, site).await {
        Ok(report) => {
            if let Err(err) = mark_application(
                state,
                site.id,
                "applied",
                &report.config_path,
                "",
                Some(report.applied_at),
            ) {
                tracing::error!("persist website apply status for {}: {err}", site.id);
            }
            Ok(report)
        }
        Err(err) => {
            let message = truncate_text(&err, 2000);
            if let Err(mark_err) = mark_application(state, site.id, "error", "", &message, None) {
                tracing::error!("persist website apply error for {}: {mark_err}", site.id);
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
        let _ = mark_application(state, site.id, "error", "", &message, None);
        message
    })
}

/// Upserts the site's `website_applications` row. An empty `config_path` keeps the stored
/// one, and `applied_at` only changes when the status is `applied`.
pub fn mark_application(
    state: &AppState,
    website_id: i64,
    status: &str,
    config_path: &str,
    last_error: &str,
    applied_at: Option<i64>,
) -> anyhow::Result<()> {
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO website_applications (website_id, status, config_path, last_error, applied_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(website_id) DO UPDATE SET
               status = excluded.status,
               config_path = CASE WHEN excluded.config_path <> '' THEN excluded.config_path ELSE website_applications.config_path END,
               last_error = excluded.last_error,
               applied_at = CASE WHEN excluded.status = 'applied' THEN excluded.applied_at ELSE website_applications.applied_at END,
               updated_at = excluded.updated_at",
            params![website_id, status, config_path, last_error, applied_at.unwrap_or(0), now],
        )?;
        Ok(())
    })
}

fn prepare_site(state: &AppState, site: &Site) -> Result<PreparedSite, String> {
    if site.provider != "nginx" {
        return Err("only the nginx provider is supported".into());
    }
    let domain = nginx::normalize_domain(&site.primary_domain).map_err(|err| err.to_string())?;
    let site_type = nginx::normalize_site_type(&site.site_type).map_err(|err| err.to_string())?;
    let paths = NginxPaths::from_root(&state.layout.root);
    let default_docroot = state.layout.sites_dir.join(&domain);
    let docroot = nginx::resolve_docroot(
        site.spec.get("root").and_then(Value::as_str),
        &default_docroot,
    )
    .map_err(|err| err.to_string())?;
    if !docroot.starts_with(&state.layout.sites_dir) || docroot == state.layout.sites_dir {
        return Err("site root must be inside the panel sites directory".into());
    }
    let upstream = if site_type == "proxy" {
        let raw = site
            .spec
            .get("proxy_pass")
            .and_then(Value::as_str)
            .unwrap_or("http://127.0.0.1:3000");
        Some(nginx::normalize_upstream(raw).map_err(|err| err.to_string())?)
    } else {
        None
    };
    let config = render_nginx_site(&NginxSiteRender {
        id: site.id,
        domain: &domain,
        site_type: &site_type,
        docroot: &docroot,
        upstream: upstream.as_deref(),
        paths: &paths,
    })
    .map_err(|err| err.to_string())?;
    let file = config_file_name(site.id);
    Ok(PreparedSite {
        config,
        config_path: paths.available.join(&file),
        enabled_path: paths.enabled.join(&file),
        docroot,
        site_type,
        enabled: site.enabled,
        paths,
    })
}

fn nginx_runtime(paths: &NginxPaths) -> Option<NginxRuntime> {
    if paths.bin.is_file() && paths.conf.is_file() {
        Some(NginxRuntime {
            home: paths.home.clone(),
            conf: paths.conf.clone(),
            bin: paths.bin.clone(),
        })
    } else {
        None
    }
}

/// `nginx -t` when `test`, else `nginx -s reload`. Failures carry Nginx's output, cut to
/// 4000 characters.
async fn run_nginx(runtime: &NginxRuntime, test: bool) -> Result<(), String> {
    let mut command = Command::new(&runtime.bin);
    command
        .arg("-p")
        .arg(&runtime.home)
        .arg("-c")
        .arg(&runtime.conf);
    if test {
        command.arg("-t");
    } else {
        command.arg("-s").arg("reload");
    }
    command.kill_on_drop(true);
    let output = match tokio::time::timeout(NGINX_CMD_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => return Err(format!("failed to start nginx: {err}")),
        Err(_) => return Err("nginx command timed out".into()),
    };
    if output.status.success() {
        return Ok(());
    }
    let mut text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !err.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&err);
    }
    if text.is_empty() {
        text = "no output".into();
    }
    Err(truncate_text(&text, 4000))
}

/// Writes a new temporary file next to `path`, syncs it, then renames it over `path`.
fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        ".armilore-site-{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o644);
    }
    let mut file = opts.open(&tmp)?;
    let result = (|| -> std::io::Result<()> {
        file.write_all(data)?;
        file.sync_all()
    })();
    drop(file);
    if let Err(err) = result {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Removes a file or symlink; a missing path is fine, a directory is an error.
fn remove_existing_file(path: &Path) -> std::io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.is_dir() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "path is a directory",
                ));
            }
            fs::remove_file(path)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

/// Enables with a relative symlink into `sites-available` (a copy on Windows), or disables
/// by removing the entry.
fn set_site_enabled(
    prepared: &PreparedSite,
    enabled: bool,
    config_bytes: &[u8],
) -> std::io::Result<()> {
    remove_existing_file(&prepared.enabled_path)?;
    if enabled {
        let file = prepared.config_path.file_name().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid config path")
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let _ = config_bytes;
            let target = Path::new("..").join("sites-available").join(file);
            symlink(target, &prepared.enabled_path)?;
        }
        #[cfg(windows)]
        {
            let _ = file;
            fs::write(&prepared.enabled_path, config_bytes)?;
        }
    }
    Ok(())
}

fn rollback_site(
    prepared: &PreparedSite,
    old_config: Option<&[u8]>,
    old_enabled: bool,
) -> Result<(), String> {
    if let Some(bytes) = old_config {
        write_atomic(&prepared.config_path, bytes)
            .map_err(|err| format!("cannot restore config: {err}"))?;
        set_site_enabled(prepared, old_enabled, bytes)
            .map_err(|err| format!("cannot restore enabled link: {err}"))?;
    } else {
        remove_existing_file(&prepared.enabled_path)
            .map_err(|err| format!("cannot remove enabled link: {err}"))?;
        remove_existing_file(&prepared.config_path)
            .map_err(|err| format!("cannot remove config: {err}"))?;
    }
    Ok(())
}

fn rollback_error(
    prepared: &PreparedSite,
    old_config: Option<&[u8]>,
    old_enabled: bool,
    cause: String,
) -> String {
    match rollback_site(prepared, old_config, old_enabled) {
        Ok(()) => cause,
        Err(err) => format!("{cause}; rollback failed: {err}"),
    }
}

async fn attempt_apply(state: &AppState, site: &Site) -> Result<ApplyReport, String> {
    let prepared = prepare_site(state, site)?;
    let simulated = state.dev_mode || cfg!(windows);
    let runtime = if simulated {
        None
    } else {
        Some(nginx_runtime(&prepared.paths).ok_or_else(|| {
            format!(
                "managed Nginx is not installed; install the Nginx app first (expected {})",
                prepared.paths.bin.display()
            )
        })?)
    };

    for dir in [
        &prepared.paths.available,
        &prepared.paths.enabled,
        &prepared.paths.logs,
    ] {
        fs::create_dir_all(dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    }
    if prepared.site_type == "static" {
        fs::create_dir_all(&prepared.docroot).map_err(|err| {
            format!(
                "cannot create site root {}: {err}",
                prepared.docroot.display()
            )
        })?;
    }

    let old_config = match fs::read(&prepared.config_path) {
        Ok(bytes) => Some(bytes),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => {
            return Err(format!(
                "cannot read previous config {}: {err}",
                prepared.config_path.display()
            ));
        }
    };
    let old_enabled = match fs::symlink_metadata(&prepared.enabled_path) {
        Ok(meta) => {
            if meta.is_dir() {
                return Err(format!(
                    "sites-enabled path is a directory: {}",
                    prepared.enabled_path.display()
                ));
            }
            true
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => false,
        Err(err) => {
            return Err(format!(
                "cannot inspect {}: {err}",
                prepared.enabled_path.display()
            ));
        }
    };
    let bytes = prepared.config.as_bytes();
    write_atomic(&prepared.config_path, bytes)
        .map_err(|err| format!("cannot write {}: {err}", prepared.config_path.display()))?;
    if let Err(err) = set_site_enabled(&prepared, prepared.enabled, bytes) {
        let cause = format!("cannot update sites-enabled: {err}");
        return Err(rollback_error(
            &prepared,
            old_config.as_deref(),
            old_enabled,
            cause,
        ));
    }
    if let Some(runtime) = &runtime {
        if let Err(err) = run_nginx(runtime, true).await {
            let cause = format!("nginx configuration test failed: {err}");
            return Err(rollback_error(
                &prepared,
                old_config.as_deref(),
                old_enabled,
                cause,
            ));
        }
        if let Err(err) = run_nginx(runtime, false).await {
            let cause = format!("nginx reload failed: {err}");
            return Err(rollback_error(
                &prepared,
                old_config.as_deref(),
                old_enabled,
                cause,
            ));
        }
    }
    Ok(ApplyReport {
        config_path: prepared.config_path.to_string_lossy().to_string(),
        applied_at: Utc::now().timestamp(),
    })
}

async fn cleanup_site_files(state: &AppState, site: &Site) -> Result<(), String> {
    let paths = NginxPaths::from_root(&state.layout.root);
    let file = config_file_name(site.id);
    let previous_status: String = state
        .db
        .with_conn(|c| {
            Ok(c.query_row(
                "SELECT COALESCE((SELECT status FROM website_applications WHERE website_id = ?1), '')",
                [site.id],
                |r| r.get(0),
            )?)
        })
        .map_err(|err| format!("cannot read previous apply status: {err}"))?;
    let mut removed = false;
    for path in [paths.enabled.join(&file), paths.available.join(&file)] {
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                if meta.is_dir() {
                    return Err(format!("expected a file at {}", path.display()));
                }
                fs::remove_file(&path)
                    .map_err(|err| format!("cannot remove {}: {err}", path.display()))?;
                removed = true;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("cannot inspect {}: {err}", path.display())),
        }
    }
    let needs_reload = removed || previous_status == "applied" || previous_status == "error";
    if needs_reload
        && !(state.dev_mode || cfg!(windows))
        && let Some(runtime) = nginx_runtime(&paths)
    {
        run_nginx(&runtime, true)
            .await
            .map_err(|err| format!("nginx configuration test failed after delete: {err}"))?;
        run_nginx(&runtime, false)
            .await
            .map_err(|err| format!("nginx reload failed after delete: {err}"))?;
    }
    Ok(())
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
