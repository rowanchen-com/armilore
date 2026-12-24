use crate::handlers::{ApiError, ApiResult, client_ip, ok_json, ok_value, require_admin, require_auth};
use crate::site_config::{self, config_file_name, render_nginx_site, NginxPaths, NginxSiteRender};
use crate::state::AppState;
use crate::tls::generate_self_signed_20y;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path as FsPath, PathBuf};
use std::time::Duration;
use tokio::process::Command as TokioCommand;

const NGINX_CMD_TIMEOUT: Duration = Duration::from_secs(20);
// Serializes every website mutation in this process. The SPA also has a
// per-tab busy flag, but multiple tabs/API clients still need a server lock so
// an apply cannot race a delete or another toggle.
static WEBSITE_APPLY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone)]
struct WebsiteRow {
    id: i64,
    primary_domain: String,
    provider: String,
    site_type: String,
    enabled: bool,
    spec: Value,
}

struct ApplyReport {
    config_path: String,
    applied_at: i64,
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

fn fetch_site(state: &AppState, id: i64) -> Result<Option<WebsiteRow>, ApiError> {
    state
        .db
        .with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id, primary_domain, provider, site_type, enabled, spec_json
                 FROM websites WHERE id = ?1",
            )?;
            let mut rows = stmt.query([id])?;
            if let Some(r) = rows.next()? {
                let spec_raw: String = r.get(5)?;
                Ok(Some(WebsiteRow {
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
        .map_err(ApiError::from)
}

pub async fn list_websites(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT w.id, w.name, w.primary_domain, w.provider, w.site_type, w.enabled,
                    w.remark, w.spec_json, w.created_at, w.updated_at,
                    COALESCE(a.status, 'draft'), COALESCE(a.config_path, ''),
                    COALESCE(a.last_error, ''), COALESCE(a.applied_at, 0)
             FROM websites w
             LEFT JOIN website_applications a ON a.website_id = w.id
             ORDER BY w.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let spec_raw: String = r.get(7)?;
            let spec: Value = serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({}));
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "primary_domain": r.get::<_, String>(2)?,
                "provider": r.get::<_, String>(3)?,
                "site_type": r.get::<_, String>(4)?,
                "enabled": r.get::<_, i64>(5)? != 0,
                "remark": r.get::<_, String>(6)?,
                "spec": spec,
                "created_at": r.get::<_, i64>(8)?,
                "updated_at": r.get::<_, i64>(9)?,
                "apply_status": r.get::<_, String>(10)?,
                "config_path": r.get::<_, String>(11)?,
                "apply_error": r.get::<_, String>(12)?,
                "applied_at": r.get::<_, i64>(13)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveWebsiteRequest {
    pub id: Option<i64>,
    pub name: String,
    pub primary_domain: String,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default = "default_site_type")]
    pub site_type: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub remark: String,
    #[serde(default)]
    pub spec: Value,
}

fn default_provider() -> String {
    "nginx".into()
}
fn default_site_type() -> String {
    "static".into()
}
fn default_true() -> bool {
    true
}

pub async fn save_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SaveWebsiteRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let _guard = WEBSITE_APPLY_LOCK.lock().await;
    let domain = site_config::normalize_domain(&req.primary_domain)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider != "nginx" {
        return Err(ApiError::bad_request("only the nginx provider is supported"));
    }
    let site_type = site_config::normalize_site_type(&req.site_type)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let spec = if req.spec.is_null() {
        json!({})
    } else if req.spec.is_object() {
        req.spec
    } else {
        return Err(ApiError::bad_request("spec must be an object"));
    };
    let default_docroot = state.layout.sites_dir.join(&domain);
    if site_type == "proxy" {
        let upstream = spec
            .get("proxy_pass")
            .and_then(Value::as_str)
            .unwrap_or("http://127.0.0.1:3000");
        site_config::normalize_upstream(upstream).map_err(|err| ApiError::bad_request(err.to_string()))?;
    } else if let Some(root) = spec.get("root").and_then(Value::as_str) {
        let resolved = site_config::resolve_docroot(Some(root), &default_docroot)
            .map_err(|err| ApiError::bad_request(err.to_string()))?;
        if !resolved.starts_with(&state.layout.sites_dir) || resolved == state.layout.sites_dir {
            return Err(ApiError::bad_request(
                "site root must be inside the panel sites directory",
            ));
        }
    }
    let name = if req.name.trim().is_empty() {
        domain.clone()
    } else {
        req.name.trim().to_string()
    };
    if name.chars().count() > 100 {
        return Err(ApiError::bad_request("name is too long"));
    }
    if req.remark.chars().count() > 2000 {
        return Err(ApiError::bad_request("remark is too long"));
    }
    let spec_json = serde_json::to_string(&spec).map_err(|err| ApiError::bad_request(err.to_string()))?;
    let now = Utc::now().timestamp();

    if let Some(id) = req.id {
        let exists: bool = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM websites WHERE id = ?1)",
                [id],
                |r| r.get(0),
            )?)
        })?;
        if !exists {
            return Err(ApiError::not_found("website not found"));
        }
    }
    let conflict: Option<i64> = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id FROM websites WHERE primary_domain = ?1 AND id <> ?2 LIMIT 1",
        )?;
        let mut rows = stmt.query(params![&domain, req.id.unwrap_or(-1)])?;
        if let Some(r) = rows.next()? {
            Ok(Some(r.get(0)?))
        } else {
            Ok(None)
        }
    })?;
    if conflict.is_some() {
        return Err(ApiError::bad_request(
            "primary_domain is already in use",
        ));
    }

    let id = state.db.with_conn(|c| {
        if let Some(id) = req.id {
            c.execute(
                "UPDATE websites SET name=?1, primary_domain=?2, provider=?3, site_type=?4, enabled=?5, remark=?6, spec_json=?7, updated_at=?8 WHERE id=?9",
                params![name, domain, provider, site_type, if req.enabled { 1 } else { 0 }, req.remark, spec_json, now, id],
            )?;
            Ok(id)
        } else {
            c.execute(
                "INSERT INTO websites (name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![name, domain, provider, site_type, if req.enabled { 1 } else { 0 }, req.remark, spec_json, now],
            )?;
            Ok(c.last_insert_rowid())
        }
    })?;

    if let Err(err) = mark_application(&state, id, "draft", "", "", None) {
        tracing::error!("mark website {id} draft: {err}");
    }
    let site = fetch_site(&state, id)?
        .ok_or_else(|| ApiError::internal("saved website could not be loaded"))?;
    let report = apply_website_record(&state, &site).await;
    let ip = client_ip(&headers);
    state.db.log_operation("website", "save", &site.primary_domain, &user.username, &ip, "success");
    state.db.log_operation(
        "website",
        "apply",
        &site.primary_domain,
        &user.username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    match report {
        Ok(r) => ok_value(json!({
            "id": id,
            "applied": true,
            "apply_status": "applied",
            "apply_error": "",
            "config_path": r.config_path,
            "applied_at": r.applied_at
        })),
        Err(err) => ok_value(json!({
            "id": id,
            "applied": false,
            "apply_status": "error",
            "apply_error": err,
            "config_path": "",
            "applied_at": 0
        })),
    }
}

pub async fn toggle_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let _guard = WEBSITE_APPLY_LOCK.lock().await;
    let site = fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let enabled = !site.enabled;
    let now = Utc::now().timestamp();
    state.db.with_conn(|c| {
        c.execute(
            "UPDATE websites SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![if enabled { 1 } else { 0 }, now, id],
        )?;
        Ok(())
    })?;
    let updated = fetch_site(&state, id)?
        .ok_or_else(|| ApiError::internal("website disappeared while toggling"))?;
    let report = apply_website_record(&state, &updated).await;
    let ip = client_ip(&headers);
    state.db.log_operation(
        "website",
        "toggle",
        &updated.primary_domain,
        &user.username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    state.db.log_operation(
        "website",
        "apply",
        &updated.primary_domain,
        &user.username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    match report {
        Ok(r) => ok_value(json!({
            "id": id,
            "enabled": enabled,
            "applied": true,
            "apply_status": "applied",
            "apply_error": "",
            "config_path": r.config_path,
            "applied_at": r.applied_at
        })),
        Err(err) => ok_value(json!({
            "id": id,
            "enabled": enabled,
            "applied": false,
            "apply_status": "error",
            "apply_error": err,
            "config_path": "",
            "applied_at": 0
        })),
    }
}

pub async fn apply_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let _guard = WEBSITE_APPLY_LOCK.lock().await;
    let site = fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let report = apply_website_record(&state, &site).await;
    let ip = client_ip(&headers);
    state.db.log_operation(
        "website",
        "apply",
        &site.primary_domain,
        &user.username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    match report {
        Ok(r) => ok_value(json!({
            "id": id,
            "applied": true,
            "apply_status": "applied",
            "apply_error": "",
            "config_path": r.config_path,
            "applied_at": r.applied_at
        })),
        Err(err) => Err(ApiError::bad_request(err)),
    }
}

pub async fn delete_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let _guard = WEBSITE_APPLY_LOCK.lock().await;
    let site = fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    if let Err(err) = cleanup_site_files(&state, &site).await {
        let message = truncate_text(&err, 2000);
        let _ = mark_application(&state, id, "error", "", &message, None);
        state.db.log_operation(
            "website",
            "delete",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            "failed",
        );
        return Err(ApiError::bad_request(message));
    }
    state.db.with_conn(|c| {
        c.execute("DELETE FROM website_applications WHERE website_id = ?1", [id])?;
        c.execute("DELETE FROM websites WHERE id = ?1", [id])?;
        Ok(())
    })?;
    state.db.log_operation(
        "website",
        "delete",
        &site.primary_domain,
        &user.username,
        &client_ip(&headers),
        "success",
    );
    ok_value(json!({ "deleted": id }))
}

pub async fn preview_website(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let site = fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let prepared = prepare_site(&state, &site).map_err(ApiError::bad_request)?;
    ok_value(json!({ "provider": site.provider, "config": prepared.config }))
}

fn prepare_site(state: &AppState, site: &WebsiteRow) -> Result<PreparedSite, String> {
    if site.provider != "nginx" {
        return Err("only the nginx provider is supported".into());
    }
    let domain = site_config::normalize_domain(&site.primary_domain).map_err(|err| err.to_string())?;
    let site_type = site_config::normalize_site_type(&site.site_type).map_err(|err| err.to_string())?;
    let paths = NginxPaths::from_root(&state.layout.root);
    let default_docroot = state.layout.sites_dir.join(&domain);
    let docroot = site_config::resolve_docroot(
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
        Some(site_config::normalize_upstream(raw).map_err(|err| err.to_string())?)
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

async fn run_nginx(runtime: &NginxRuntime, test: bool) -> Result<(), String> {
    let mut command = TokioCommand::new(&runtime.bin);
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

fn write_atomic(path: &FsPath, data: &[u8]) -> std::io::Result<()> {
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

fn remove_existing_file(path: &FsPath) -> std::io::Result<()> {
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

fn set_site_enabled(prepared: &PreparedSite, enabled: bool, config_bytes: &[u8]) -> std::io::Result<()> {
    remove_existing_file(&prepared.enabled_path)?;
    if enabled {
        let file = prepared
            .config_path
            .file_name()
            .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid config path"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let target = FsPath::new("..").join("sites-available").join(file);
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

fn rollback_site(prepared: &PreparedSite, old_config: Option<&[u8]>, old_enabled: bool) -> Result<(), String> {
    if let Some(bytes) = old_config {
        write_atomic(&prepared.config_path, bytes).map_err(|err| format!("cannot restore config: {err}"))?;
        set_site_enabled(prepared, old_enabled, bytes).map_err(|err| format!("cannot restore enabled link: {err}"))?;
    } else {
        remove_existing_file(&prepared.enabled_path).map_err(|err| format!("cannot remove enabled link: {err}"))?;
        remove_existing_file(&prepared.config_path).map_err(|err| format!("cannot remove config: {err}"))?;
    }
    Ok(())
}

fn rollback_error(prepared: &PreparedSite, old_config: Option<&[u8]>, old_enabled: bool, cause: String) -> String {
    match rollback_site(prepared, old_config, old_enabled) {
        Ok(()) => cause,
        Err(err) => format!("{cause}; rollback failed: {err}"),
    }
}

async fn attempt_apply(state: &AppState, site: &WebsiteRow) -> Result<ApplyReport, String> {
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

    for dir in [&prepared.paths.available, &prepared.paths.enabled, &prepared.paths.logs] {
        fs::create_dir_all(dir)
            .map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    }
    if prepared.site_type == "static" {
        fs::create_dir_all(&prepared.docroot)
            .map_err(|err| format!("cannot create site root {}: {err}", prepared.docroot.display()))?;
    }

    let old_config = match fs::read(&prepared.config_path) {
        Ok(bytes) => Some(bytes),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("cannot read previous config {}: {err}", prepared.config_path.display())),
    };
    let old_enabled = match fs::symlink_metadata(&prepared.enabled_path) {
        Ok(meta) => {
            if meta.is_dir() {
                return Err(format!("sites-enabled path is a directory: {}", prepared.enabled_path.display()));
            }
            true
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => false,
        Err(err) => return Err(format!("cannot inspect {}: {err}", prepared.enabled_path.display())),
    };
    let bytes = prepared.config.as_bytes();
    write_atomic(&prepared.config_path, bytes)
        .map_err(|err| format!("cannot write {}: {err}", prepared.config_path.display()))?;
    if let Err(err) = set_site_enabled(&prepared, prepared.enabled, bytes) {
        let cause = format!("cannot update sites-enabled: {err}");
        return Err(rollback_error(&prepared, old_config.as_deref(), old_enabled, cause));
    }
    if let Some(runtime) = &runtime {
        if let Err(err) = run_nginx(runtime, true).await {
            let cause = format!("nginx configuration test failed: {err}");
            return Err(rollback_error(&prepared, old_config.as_deref(), old_enabled, cause));
        }
        if let Err(err) = run_nginx(runtime, false).await {
            let cause = format!("nginx reload failed: {err}");
            return Err(rollback_error(&prepared, old_config.as_deref(), old_enabled, cause));
        }
    }
    Ok(ApplyReport {
        config_path: prepared.config_path.to_string_lossy().to_string(),
        applied_at: Utc::now().timestamp(),
    })
}

async fn apply_website_record(state: &AppState, site: &WebsiteRow) -> Result<ApplyReport, String> {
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

fn mark_application(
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

async fn cleanup_site_files(state: &AppState, site: &WebsiteRow) -> Result<(), String> {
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
    if needs_reload && !(state.dev_mode || cfg!(windows)) {
        if let Some(runtime) = nginx_runtime(&paths) {
            run_nginx(&runtime, true)
                .await
                .map_err(|err| format!("nginx configuration test failed after delete: {err}"))?;
            run_nginx(&runtime, false)
                .await
                .map_err(|err| format!("nginx reload failed after delete: {err}"))?;
        }
    }
    Ok(())
}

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

pub async fn list_certificates(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let _user = require_auth(&state, &headers)?;
    let items = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT id, name, source, domains_json, issuer, fingerprint, not_before, not_after, bound_panel, created_at
             FROM certificates ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let domains_raw: String = r.get(3)?;
            let domains: Vec<String> = serde_json::from_str(&domains_raw).unwrap_or_default();
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "source": r.get::<_, String>(2)?,
                "domains": domains,
                "issuer": r.get::<_, String>(4)?,
                "fingerprint": r.get::<_, String>(5)?,
                "not_before": r.get::<_, i64>(6)?,
                "not_after": r.get::<_, i64>(7)?,
                "bound_panel": r.get::<_, i64>(8)? != 0,
                "created_at": r.get::<_, i64>(9)?
            }))
        })?;
        Ok(rows.flatten().collect::<Vec<_>>())
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct CreateCertificateRequest {
    pub name: String,
    #[serde(default = "default_cert_source")]
    pub source: String, // "self_signed" | "manual"
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(default)]
    pub cert_pem: String,
    #[serde(default)]
    pub key_pem: String,
}

fn default_cert_source() -> String {
    "self_signed".into()
}

pub async fn create_certificate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateCertificateRequest>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError::bad_request("certificate name required"));
    }
    let now = Utc::now().timestamp();

    let (source, domains, issuer, fingerprint, not_after, cert_pem, key_pem) = match req.source.as_str() {
        "self_signed" => {
            let cert = generate_self_signed_20y(&req.domains)?;
            (
                "self_signed".to_string(),
                cert.sans,
                "Armilore Self-Signed (20y)".to_string(),
                cert.fingerprint,
                cert.not_after,
                cert.cert_pem,
                cert.key_pem,
            )
        }
        "manual" => {
            if !req.cert_pem.contains("BEGIN CERTIFICATE") || !req.key_pem.contains("PRIVATE KEY") {
                return Err(ApiError::bad_request("valid PEM certificate and private key required"));
            }
            let fp = hex::encode(Sha256::digest(req.cert_pem.as_bytes()));
            (
                "manual".to_string(),
                req.domains,
                "Manual PEM Upload".to_string(),
                fp,
                now + 365 * 86400,
                req.cert_pem.trim().to_string(),
                req.key_pem.trim().to_string(),
            )
        }
        _ => return Err(ApiError::bad_request("supported sources: self_signed, manual")),
    };

    let domains_json = serde_json::to_string(&domains).unwrap_or_else(|_| "[]".into());
    let id = state.db.with_conn(|c| {
        c.execute(
            "INSERT INTO certificates (name, source, domains_json, issuer, fingerprint, not_before, not_after, cert_pem, key_pem, bound_panel, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?6)",
            params![name, source, domains_json, issuer, fingerprint, now, not_after, cert_pem, key_pem],
        )?;
        Ok(c.last_insert_rowid())
    })?;

    state.db.log_operation("certificate", "create", name, &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "id": id }))
}

pub async fn delete_certificate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((_entrance, id)): Path<(String, i64)>,
) -> ApiResult {
    let user = require_admin(&state, &headers)?;
    let bound: i64 = state.db.with_conn(|c| {
        Ok(c.query_row("SELECT bound_panel FROM certificates WHERE id = ?1", params![id], |r| r.get(0)).unwrap_or(0))
    })?;
    if bound != 0 {
        return Err(ApiError::bad_request("cannot delete certificate currently bound to panel"));
    }
    state.db.with_conn(|c| {
        c.execute("DELETE FROM certificates WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    state.db.log_operation("certificate", "delete", &id.to_string(), &user.username, &client_ip(&headers), "success");
    ok_value(json!({ "deleted": id }))
}
