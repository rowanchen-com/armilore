//! Transactional apply to managed or system Nginx. The config is written atomically
//! and the `sites-enabled` link updated; then `nginx -t` and `nginx -s reload` run, and any
//! failure restores the previous files. The outcome is recorded in `website_applications`.
//! Dev mode and Windows write the files but skip Nginx.

use crate::sites::nginx::{
    self, NginxPaths, NginxSiteRender, SiteOptions, config_file_name, render_site,
};
use crate::state::AppState;
use jiff::Timestamp;
use rusqlite::params;
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::OwnedMutexGuard;

const NGINX_CMD_TIMEOUT: Duration = Duration::from_secs(20);

/// Serializes every website and Nginx config mutation through the unified `ops` lock registry.
pub async fn lock() -> OwnedMutexGuard<()> {
    crate::ops::lock_resource("website").await
}

/// A row of the `websites` table, as the apply needs it.
#[derive(Debug, Clone)]
pub struct Site {
    pub(crate) id: i64,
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
    pub fn paths(&self, state: &AppState) -> anyhow::Result<NginxPaths> {
        nginx::Deployment::from_spec(&self.spec)?.paths(state)
    }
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
    socket: Option<PathBuf>,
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
            "SELECT id, primary_domain, provider, site_type, enabled, spec_json, name, remark,revision,custom_config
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
                revision:r.get(8)?,
                custom_config:r.get(9)?,
            }))
        } else {
            Ok(None)
        }
    })
}

/// The Nginx config the site would get, without writing anything.
pub fn render(state: &AppState, site: &Site) -> Result<String, String> {
    let prepared = prepare_site(state, site)?;
    if site.custom_config.is_empty() {
        return Ok(prepared.config);
    }
    let (bytes, _) = read_owned_config(&prepared, site.id)?;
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

/// Applies the site and records the result. Errors are cut to 2000 characters.
pub async fn apply_site(state: &AppState, site: &Site) -> Result<ApplyReport, String> {
    match attempt_apply(state, site).await {
        Ok(report) => Ok(report),
        Err(err) => {
            let message = truncate_text(&err, 2000);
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

fn record_error(state: &AppState, id: i64, message: &str) -> anyhow::Result<()> {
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
fn commit_application(state: &AppState, site: &Site, report: &ApplyReport) -> anyhow::Result<()> {
    state.db.with_conn(|c|{
        let tx=c.unchecked_transaction()?;
        let rows=tx.execute(
            "UPDATE websites SET name=?1, primary_domain=?2, provider=?3, site_type=?4,
                enabled=?5, remark=?6, spec_json=?7, updated_at=?8,custom_config=?10,revision=revision+1 WHERE id=?9 AND revision=?11",
            params![site.name,site.primary_domain,site.provider,site.site_type,site.enabled,
                site.remark, serde_json::to_string(&site.spec)?,report.applied_at,site.id,site.custom_config,site.revision],
        )?;
        anyhow::ensure!(rows==1,"site disappeared during apply");
        tx.execute(
            "INSERT INTO website_applications (website_id,status,config_path,last_error,applied_at,updated_at)
             VALUES (?1,'applied',?2,'',?3,?3)
             ON CONFLICT(website_id) DO UPDATE SET status='applied',config_path=excluded.config_path,
                last_error='',applied_at=excluded.applied_at,updated_at=excluded.updated_at",
            params![site.id,report.config_path,report.applied_at],
        )?;
        tx.commit()?;
        Ok(())
    })
}

fn prepare_site(state: &AppState, site: &Site) -> Result<PreparedSite, String> {
    if site.provider != "nginx" {
        return Err("only the nginx provider is supported".into());
    }
    let domain = nginx::normalize_domain(&site.primary_domain).map_err(|err| err.to_string())?;
    let site_type = nginx::normalize_site_type(&site.site_type).map_err(|err| err.to_string())?;
    let paths = site.paths(state).map_err(|err| err.to_string())?;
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
    let opts = SiteOptions::parse(&site.spec, &domain, &site_type).map_err(|e| e.to_string())?;
    let socket = if site_type == "php" {
        Some(nginx::php_socket(&state.layout.root, &opts.php).map_err(|e| e.to_string())?)
    } else {
        None
    };
    let docroot = if site_type != "proxy" && !opts.run_dir.is_empty() {
        docroot.join(&opts.run_dir)
    } else {
        docroot
    };
    let config = render_site(
        &NginxSiteRender {
            id: site.id,
            domain: &domain,
            site_type: &site_type,
            docroot: &docroot,
            upstream: upstream.as_deref(),
            paths: &paths,
        },
        &opts,
        socket.as_deref(),
    )
    .map_err(|err| err.to_string())?;
    let file = config_file_name(site.id);
    Ok(PreparedSite {
        config,
        config_path: paths.available.join(&file),
        enabled_path: paths.enabled.join(&file),
        docroot,
        site_type,
        socket,
        enabled: site.enabled,
        paths,
    })
}

fn nginx_runtime(paths: &NginxPaths) -> Option<NginxRuntime> {
    if paths.present() {
        Some(NginxRuntime {
            home: paths.home.clone(),
            conf: paths.conf.clone(),
            bin: paths.bin.clone(),
        })
    } else {
        None
    }
}

/// Validate and reload the exact binary and config selected by the native editor.
pub(crate) async fn reload_editor_config(root: &Path, conf: &Path) -> Result<(), String> {
    let paths = NginxPaths::from_root(root);
    let runtime = if conf == paths.conf {
        nginx_runtime(&paths)
            .ok_or_else(|| "managed Nginx binary or configuration not found".to_owned())?
    } else if conf == Path::new("/etc/nginx/nginx.conf") {
        NginxRuntime {
            home: PathBuf::new(),
            bin: PathBuf::from("/usr/sbin/nginx"),
            conf: conf.into(),
        }
    } else {
        return Err("unexpected Nginx configuration path".into());
    };
    run_nginx(&runtime, true).await?;
    run_nginx(&runtime, false).await
}

/// `nginx -t` when `test`, else `nginx -s reload`. Failures carry Nginx's output, cut to
/// 4000 characters.
async fn run_nginx(runtime: &NginxRuntime, test: bool) -> Result<(), String> {
    let mut command = Command::new(&runtime.bin);
    if !runtime.home.as_os_str().is_empty() {
        command.arg("-p").arg(&runtime.home);
    }
    command.arg("-c").arg(&runtime.conf);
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

/// Validate that the active main config actually includes this site. The expanded config
/// can contain private data; it is never sent to the client or persisted in task output.
async fn check_included(runtime: &NginxRuntime, site: &PreparedSite) -> Result<(), String> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    let mut command = Command::new(&runtime.bin);
    if !runtime.home.as_os_str().is_empty() {
        command.arg("-p").arg(&runtime.home);
    }
    command
        .arg("-c")
        .arg(&runtime.conf)
        .arg("-T")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    let check = async {
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let mut stdout = child.stdout.take().ok_or("nginx output unavailable")?;
        let mut part = [0u8; 16384];
        let mut line = Vec::new();
        let mut found_enabled = false;
        let mut found_available = false;
        let enabled = format!("# configuration file {}:", site.enabled_path.display());
        let available = format!("# configuration file {}:", site.config_path.display());
        loop {
            let n = stdout.read(&mut part).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            for &byte in &part[..n] {
                if byte == b'\n' {
                    found_enabled |= line == enabled.as_bytes();
                    found_available |= line == available.as_bytes();
                    line.clear();
                } else if line.len() < 8192 {
                    line.push(byte);
                }
            }
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("cannot verify Nginx includes".to_owned());
        }
        if found_available {
            return Err(format!(
                "{} directly loads {}. Include sites-enabled only",
                runtime.conf.display(),
                site.config_path.display()
            ));
        }
        if !site.enabled && found_enabled {
            return Err(format!(
                "disabled site remains loaded: {}",
                site.enabled_path.display()
            ));
        }
        if site.enabled && !found_enabled {
            return Err(format!(
                "{} does not load {}",
                runtime.conf.display(),
                site.enabled_path.display()
            ));
        }
        Ok(())
    };
    tokio::time::timeout(NGINX_CMD_TIMEOUT, check)
        .await
        .map_err(|_| "nginx include check timed out".to_string())?
}

/// Writes a new temporary file next to `path`, syncs it, then renames it over `path`.
fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    write_with_mode(path, data, 0o644)
}

fn write_with_mode(path: &Path, data: &[u8], _mode: u32) -> std::io::Result<()> {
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
        opts.mode(_mode);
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
            let avail_dir = prepared
                .paths
                .available
                .file_name()
                .unwrap_or_else(|| std::ffi::OsStr::new("sites-available"));
            let target = Path::new("..").join(avail_dir).join(file);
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
        // A valid managed symlink may have been dangling before this repair.
        set_site_enabled(prepared, old_enabled, &[])
            .map_err(|err| format!("cannot restore previous link: {err}"))?;
        remove_existing_file(&prepared.config_path)
            .map_err(|err| format!("cannot remove config: {err}"))?;
    }
    Ok(())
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

async fn attempt_apply(state: &AppState, site: &Site) -> Result<ApplyReport, String> {
    let mut prepared = prepare_site(state, site)?;
    let (old_config, old_enabled) = read_owned_config(&prepared, site.id)?;
    if !site.custom_config.is_empty() {
        prepared.config = custom_content(site, old_config.as_deref())?;
    }
    let mut cert_files = None;
    if site.enabled
        && let Some(id) = site.spec["certificate_id"].as_i64()
    {
        let (cert, key, manual) = state
            .db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT cert_pem,key_pem,source='manual' FROM certificates WHERE id=?1",
                    [id],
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
        let mut names = vec![site.primary_domain.clone()];
        names.extend(
            SiteOptions::parse(&site.spec, &site.primary_domain, &site.site_type)
                .map_err(|e| e.to_string())?
                .aliases,
        );
        let fingerprint =
            crate::tls::check_site_pair(&cert, &key, &names).map_err(|e| e.to_string())?;
        if manual {
            let (start, end) = crate::tls::certificate_dates(&cert)
                .await
                .map_err(|e| format!("openssl x509: {e}"))?;
            // Older imports used the upload day plus one year. Repair them as they are bound.
            state
                .db
                .with_conn(|c| {
                    c.execute(
                        "UPDATE certificates SET not_before=?1,not_after=?2,fingerprint=?3
                         WHERE id=?4 AND (not_before<>?1 OR not_after<>?2 OR fingerprint<>?3)",
                        params![start, end, fingerprint, id],
                    )?;
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            if !(start..end).contains(&Timestamp::now().as_second()) {
                return Err("certificate is not currently valid".into());
            }
        }
        cert_files = Some((id, key, cert));
    }
    let simulated = state.dev_mode || cfg!(windows);
    let runtime = if simulated {
        None
    } else {
        Some(nginx_runtime(&prepared.paths).ok_or_else(|| {
            format!(
                "selected Nginx deployment is unavailable (expected {})",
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
    if !simulated
        && prepared.enabled
        && let Some(socket) = &prepared.socket
        && !nginx::socket_exists(socket)
    {
        return Err(format!("start PHP-FPM first: {}", socket.display()));
    }
    if prepared.site_type != "proxy" && prepared.enabled {
        for path in prepared
            .docroot
            .ancestors()
            .take_while(|p| *p != state.layout.sites_dir.as_path())
        {
            if path.is_symlink() {
                return Err(format!(
                    "site directory cannot be a symlink: {}",
                    path.display()
                ));
            }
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
        old_config,
        old_enabled,
        runtime.as_ref(),
        cert_files,
        true,
    )
    .await
}

/// The raw editor and the structured form must use the same ownership checks,
/// reload and compensation, including when a database commit fails.
pub(crate) fn actual_config(state: &AppState, site: &Site) -> Result<Option<Vec<u8>>, String> {
    let prepared = prepare_site(state, site)?;
    Ok(read_owned_config(&prepared, site.id)?.0)
}

pub(super) async fn publish_raw(
    state: &AppState,
    site: &Site,
    body: String,
) -> Result<String, String> {
    let mut prepared = prepare_site(state, site)?;
    let (old_config, old_enabled) = read_owned_config(&prepared, site.id)?;
    let runtime = if state.full_host_access {
        Some(nginx_runtime(&prepared.paths).ok_or("selected Nginx deployment is unavailable")?)
    } else {
        None
    };
    for dir in [
        &prepared.paths.logs,
        &prepared.paths.available,
        &prepared.paths.enabled,
    ] {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut updated = site.clone();
    updated.custom_config = if body == prepared.config {
        String::new()
    } else {
        crate::auth::sha256_hex(&body)
    };
    prepared.config = body;
    let report = publish(
        state,
        &updated,
        &prepared,
        old_config,
        old_enabled,
        runtime.as_ref(),
        None,
        false,
    )
    .await?;
    Ok(report.config_path)
}

#[allow(clippy::too_many_arguments)]
async fn publish(
    state: &AppState,
    site: &Site,
    prepared: &PreparedSite,
    old_config: Option<Vec<u8>>,
    old_enabled: bool,
    runtime: Option<&NginxRuntime>,
    cert: Option<(i64, String, String)>,
    structured: bool,
) -> Result<ApplyReport, String> {
    let mut writes: Vec<(PathBuf, Vec<u8>)> = Vec::new();
    if let Some((id, key, cert)) = cert {
        let root = state.layout.site_cert_dir();
        if root.is_symlink() {
            return Err("invalid site certificate directory".into());
        }
        writes.push((root.join(format!("site-{id}.key")), key.into_bytes()));
        writes.push((root.join(format!("site-{id}.pem")), cert.into_bytes()));
    }
    let auth = prepared
        .paths
        .auth_dir
        .join(format!("site-{}.htpasswd", site.id));
    if structured && site.custom_config.is_empty() {
        if prepared.paths.auth_dir.is_symlink() {
            return Err("invalid site authentication directory".into());
        }
        let opts = SiteOptions::parse(&site.spec, &site.primary_domain, &site.site_type)
            .map_err(|e| e.to_string())?;
        if opts.basic_auth.enabled {
            writes.push((
                auth.clone(),
                format!("{}\n", opts.basic_auth.htpasswd_entry.trim()).into_bytes(),
            ));
        }
    }
    let snapshot = site_snapshot_path(state, site.id);
    if snapshot.parent().is_some_and(|p| p.is_symlink()) || state.layout.recovery_dir.is_symlink() {
        return Err("invalid website snapshot directory".into());
    }
    if let Some(old) = old_config
        .as_ref()
        .filter(|v| v.as_slice() != prepared.config.as_bytes())
    {
        writes.push((snapshot, old.clone()));
    }
    let paths = writes.iter().map(|(p, _)| p.as_path()).collect::<Vec<_>>();
    let mut side = crate::ops::FileBackup::capture_optional(&paths).map_err(|e| e.to_string())?;
    let mut changed = false;
    let mut sent = false;
    let result = async {
        let files = writes
            .iter()
            .map(|(p, b)| (p.as_path(), b.as_slice()))
            .collect::<Vec<_>>();
        side.apply_writes(&files)
            .map_err(|e| format!("cannot prepare site files: {e}"))?;
        #[cfg(unix)]
        if writes.iter().any(|(p, _)| p == &auth) {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&auth, fs::Permissions::from_mode(0o640))
                .map_err(|e| e.to_string())?;
        }
        let (current, linked) = read_owned_config(prepared, site.id)?;
        if current != old_config || linked != old_enabled {
            return Err("Nginx configuration changed during apply".into());
        }
        let content = prepared.config.as_bytes();
        write_atomic(&prepared.config_path, content).map_err(|e| e.to_string())?;
        changed = true;
        set_site_enabled(prepared, prepared.enabled, content).map_err(|e| e.to_string())?;
        if let Some(runtime) = runtime {
            run_nginx(runtime, true).await?;
            check_included(runtime, prepared).await?;
            sent = true;
            run_nginx(runtime, false).await?;
        }
        let report = ApplyReport {
            config_path: prepared.config_path.to_string_lossy().to_string(),
            applied_at: Timestamp::now().as_second(),
        };
        commit_application(state, site, &report)
            .map_err(|e| format!("cannot commit website: {e}"))?;
        Ok::<_, String>(report)
    }
    .await;
    match result {
        Ok(report) => Ok(report),
        Err(mut issue) => {
            if let Err(e) = side.rollback() {
                issue.push_str(&format!("; companion file rollback failed: {e}"));
            }
            if changed {
                issue = restore_after_reload(
                    prepared,
                    old_config.as_deref(),
                    old_enabled,
                    runtime.filter(|_| sent),
                    issue,
                )
                .await;
            }
            Err(issue)
        }
    }
}

/// Never replace an unrelated file inside a system-managed configuration directory.
fn read_owned_config(site: &PreparedSite, id: i64) -> Result<(Option<Vec<u8>>, bool), String> {
    for dir in [&site.paths.enabled, &site.paths.available, &site.paths.logs] {
        if dir.is_symlink() {
            return Err(format!("expected a real directory: {}", dir.display()));
        }
    }
    let path = &site.config_path;
    let config = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= 4 * 1024 * 1024 => {
            let bytes = fs::read(path).map_err(|e| e.to_string())?;
            if !bytes.starts_with(format!("# Managed by Armilore. site_id={id};").as_bytes()) {
                return Err(format!(
                    "refusing to modify an unmanaged config: {}",
                    path.display()
                ));
            }
            Some(bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
        Ok(_) => return Err(format!("invalid configuration file: {}", path.display())),
    };
    let enabled = match fs::symlink_metadata(&site.enabled_path) {
        Ok(meta) => {
            #[cfg(unix)]
            let valid = meta.file_type().is_symlink()
                && fs::read_link(&site.enabled_path).is_ok_and(|target| {
                    let avail_dir = site
                        .paths
                        .available
                        .file_name()
                        .unwrap_or_else(|| std::ffi::OsStr::new("sites-available"));
                    target == Path::new("..").join(avail_dir).join(config_file_name(id))
                        || target.as_path() == path.as_path()
                });
            #[cfg(not(unix))]
            let valid = meta.is_file()
                && fs::read(&site.enabled_path).is_ok_and(|bytes| Some(&bytes) == config.as_ref());
            if !valid {
                return Err(format!(
                    "unexpected sites-enabled entry: {}",
                    site.enabled_path.display()
                ));
            }
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(e.to_string()),
    };
    Ok((config, enabled))
}

/// Do not require a still-valid PHP runtime, certificate or upstream to delete a broken site.
async fn cleanup_site_files(state: &AppState, site: &Site) -> Result<(), String> {
    let paths = site.paths(state).map_err(|err| err.to_string())?;
    let file = config_file_name(site.id);
    let prepared = PreparedSite {
        config: String::new(),
        config_path: paths.available.join(&file),
        enabled_path: paths.enabled.join(&file),
        paths,
        docroot: PathBuf::new(),
        site_type: site.site_type.clone(),
        socket: None,
        enabled: false,
    };
    let (old_config, old_enabled) = read_owned_config(&prepared, site.id)?;
    let previously_live=site.enabled && state.db.with_conn(|c| {
        Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM website_applications WHERE website_id=?1 AND applied_at>0)",[site.id],|r|r.get::<_,bool>(0))?)
    }).map_err(|e|e.to_string())?;
    let needs_reload =
        old_enabled || previously_live || (old_config.is_some() && prepared.paths.present());
    let runtime = if needs_reload && state.full_host_access {
        Some(
            nginx_runtime(&prepared.paths)
                .ok_or("cannot remove an active site without its Nginx binary and configuration")?,
        )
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
            check_included(runtime, &prepared).await?;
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
    for path in [
        site_snapshot_path(state, site.id),
        prepared
            .paths
            .auth_dir
            .join(format!("site-{}.htpasswd", site.id)),
    ] {
        if path.parent().is_some_and(|p| p.is_symlink()) {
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
