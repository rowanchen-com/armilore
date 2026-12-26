//! Websites: list, create or update, enable or disable, apply, preview and delete. Every
//! change is applied to Nginx at once, under one process-wide lock.

use crate::http::error::{ApiError, ApiResult, ok_json, ok_value};
use crate::http::extract::{AdminUser, AuthUser, client_ip};
use crate::sites::apply::{self, ApplyReport};
use crate::sites::nginx;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use jiff::Timestamp;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

pub async fn list_websites(State(state): State<AppState>, AuthUser(user): AuthUser) -> ApiResult {
    let items = state.db.with_conn(|c| {
        let mut php=std::collections::HashMap::<String,Option<i64>>::new();
        if user.is_admin(){
            let mut q=c.prepare("SELECT id,version,deployment FROM app_installs WHERE package='php' AND version<>'' AND deployment IN ('system','standalone')")?;
            let mut rows=q.query([])?;
            while let Some(row)=rows.next()?{
                let source=if row.get::<_,String>(2)?=="system"{"system"}else{"managed"};
                let identifier=format!("{source}:{}",row.get::<_,String>(1)?);
                php.entry(identifier).and_modify(|v|*v=None).or_insert(Some(row.get(0)?));
            }
        }
        let mut stmt = c.prepare(
            "SELECT w.id, w.name, w.primary_domain, w.provider, w.site_type, w.enabled,
                    w.remark, w.spec_json, w.created_at, w.updated_at,
                    COALESCE(a.status, 'draft'), COALESCE(a.config_path, ''),
                    COALESCE(a.last_error, ''), COALESCE(a.applied_at, 0),w.revision,w.custom_config<>''
             FROM websites w
             LEFT JOIN website_applications a ON a.website_id = w.id
             ORDER BY w.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let spec_raw: String = r.get(7)?;
            let mut spec: Value = serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({}));
            if let Some(auth) = spec.get_mut("basic_auth").and_then(Value::as_object_mut) {
                let configured = auth
                    .remove("htpasswd_entry")
                    .and_then(|v| v.as_str().map(|s| !s.is_empty()))
                    .unwrap_or(false);
                auth.remove("password");
                auth.insert("configured".into(), json!(configured));
            }
            if !user.is_admin()
                && let Some(obj) = spec.as_object_mut()
            {
                obj.remove("database");
            }
            let binding=spec["php"].as_str().filter(|_|r.get::<_,String>(4).is_ok_and(|s|s=="php"));
            let runtime=binding.and_then(|s|php.get(s).copied().flatten());
            let ready=if state.full_host_access && user.is_admin(){
                binding.and_then(|s|nginx::php_socket(&state.layout.root,s).ok()).map(|p|nginx::socket_exists(&p))
            }else{None};
            let domain: String = r.get(2)?;
            let root = spec["root"]
                .as_str()
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| state.layout.sites_dir.join(&domain));
            Ok(json!({
                "document_root":root,
                "php_install_id":runtime,"php_socket_ready":ready,
                "simulated":state.dev_mode || cfg!(windows),
                "revision":r.get::<_,i64>(14)?,"custom_config":r.get::<_,bool>(15)?,
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "primary_domain": domain,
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
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    ok_json(items)
}

#[derive(Deserialize)]
pub struct SaveWebsiteRequest {
    revision: Option<i64>,
    #[serde(default)]
    regenerate: bool,
    id: Option<i64>,
    name: String,
    primary_domain: String,
    #[serde(default = "default_provider")]
    provider: String,
    #[serde(default = "default_site_type")]
    site_type: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    remark: String,
    #[serde(default)]
    spec: Value,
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

/// Only the panel's fixed deployments are exposed. New sites prefer standalone Nginx
/// when both are available. Existing sites keep the deployment recorded in their spec.
pub async fn engines(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    let standalone = nginx::NginxPaths::from_root(&state.layout.root);
    let system = nginx::NginxPaths::system(&state.layout.root);
    ok_value(json!({
        "standalone":standalone.present(),
        "system":state.full_host_access&&system.present()&&system.available.is_dir()&&system.enabled.is_dir(),
    }))
}

pub async fn php_runtimes(State(state): State<AppState>, _: AdminUser) -> ApiResult {
    ok_json(nginx::php_runtimes(&state.layout.root))
}

// Keep the lock and the compensating reload alive even if the client disconnects.
async fn finish_change(
    change: impl std::future::Future<Output = ApiResult> + Send + 'static,
) -> ApiResult {
    let guard = apply::lock().await;
    tokio::spawn(async move {
        let _guard = guard;
        change.await
    })
    .await
    .map_err(|err| ApiError::internal(format!("website operation interrupted: {err}")))?
}

/// A failed first deployment remains editable. Failed edits keep the saved definition.
pub async fn save_website(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveWebsiteRequest>,
) -> ApiResult {
    finish_change(save_locked(state, user.username, headers, req)).await
}

async fn save_locked(
    state: AppState,
    username: String,
    headers: HeaderMap,
    req: SaveWebsiteRequest,
) -> ApiResult {
    let domain = nginx::normalize_domain(&req.primary_domain)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider != "nginx" {
        return Err(ApiError::bad_request(
            "only the nginx provider is supported",
        ));
    }
    let site_type = nginx::normalize_site_type(&req.site_type)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let mut spec = if req.spec.is_null() {
        json!({})
    } else if req.spec.is_object() {
        req.spec
    } else {
        return Err(ApiError::bad_request("spec must be an object"));
    };
    let previous = if let Some(id) = req.id {
        Some(
            apply::fetch_site(&state, id)?
                .ok_or_else(|| ApiError::not_found("website not found"))?,
        )
    } else {
        None
    };
    let base_revision = previous.as_ref().map_or(0, |site| site.revision);
    if let Some(old) = &previous {
        if req.revision != Some(old.revision) {
            return Err(ApiError::bad_request("website changed; reopen the form"));
        }
        if !old.custom_config.is_empty() && req.regenerate {
            let disk = apply::actual_config(&state, old).map_err(ApiError::bad_request)?;
            if let Some(bytes) = disk
                && crate::auth::sha256_hex(&bytes) != old.custom_config
            {
                return Err(ApiError::bad_request(
                    "manual configuration changed outside the panel; review the source before regenerating",
                ));
            }
        }
        if !old.custom_config.is_empty() && !req.regenerate {
            return Err(ApiError::bad_request(
                "manual Nginx configuration requires confirmation before regeneration",
            ));
        }
    }
    if let Some(auth) = spec.get_mut("basic_auth").and_then(Value::as_object_mut) {
        auth.remove("configured");
        auth.remove("htpasswd_entry");
        if auth.get("enabled") == Some(&Value::Bool(true))
            && auth
                .get("password")
                .and_then(Value::as_str)
                .unwrap_or("")
                .is_empty()
        {
            let stored = previous
                .as_ref()
                .and_then(|site| site.spec["basic_auth"]["htpasswd_entry"].as_str())
                .ok_or_else(|| ApiError::bad_request("Basic Auth password required"))?;
            if auth
                .get("username")
                .and_then(Value::as_str)
                .is_some_and(|s| s != stored.split(':').next().unwrap_or(""))
            {
                return Err(ApiError::bad_request(
                    "provide the password when changing the Basic Auth username",
                ));
            }
            auth.insert("htpasswd_entry".into(), json!(stored));
        }
    }
    if let Some(binding) = spec.get("database").filter(|v| !v.is_null()) {
        let profile = binding["profile"].as_str().unwrap_or("").trim().to_owned();
        let name = binding["name"].as_str().unwrap_or("").trim().to_owned();
        if profile.is_empty() || name.is_empty() {
            return Err(ApiError::bad_request("database profile and name required"));
        }
        let normalized = json!({"profile":profile,"name":name});
        if !previous
            .as_ref()
            .is_some_and(|site| site.spec["database"] == normalized)
        {
            super::databases_ops::verify_site_database(&state, &profile, &name)
                .await
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
        }
        spec["database"] = normalized;
    }
    let options = nginx::SiteOptions::parse(&spec, &domain, &site_type)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    spec["aliases"] = json!(options.aliases);
    spec["proxy_rules"] = json!(options.proxy_rules);
    spec["hotlink"] = json!(options.hotlink);
    spec["basic_auth"] = json!(options.basic_auth);
    spec["ip_filter"] = json!(options.ip_filter);
    spec["custom_headers"] = json!(options.custom_headers);
    spec["ssl_policy"] = json!(options.ssl_policy);
    spec["client_max_body_size"] = json!(options.client_max_body_size);
    spec["default_server"] = json!(options.default_server);
    if site_type == "php" {
        nginx::php_socket(&state.layout.root, &options.php)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
    }
    if let Some(previous) = previous {
        let id = previous.id;
        let old_spec = previous.spec;
        let previous_mode = nginx::Deployment::from_spec(&old_spec)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        if spec.get("deployment").is_none() {
            spec["deployment"] = json!(previous_mode);
        }
        let next_mode = nginx::Deployment::from_spec(&spec)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        if next_mode != previous_mode {
            let previously_applied=state.db.with_conn(|c| {
                Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM website_applications WHERE website_id=?1 AND applied_at>0)",[id],|r|r.get::<_,bool>(0))?)
            })?;
            if previous.enabled && previously_applied {
                return Err(ApiError::bad_request(
                    "disable the existing site before changing its Nginx deployment",
                ));
            }
            let old_paths = previous_mode
                .paths(&state)
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
            let file = nginx::config_file_name(id);
            for path in [
                old_paths.available.join(&file),
                old_paths.enabled.join(&file),
            ] {
                match std::fs::symlink_metadata(&path) {
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                    _ => {
                        return Err(ApiError::bad_request(
                            "site already has a configuration in another Nginx deployment",
                        ));
                    }
                }
            }
        }
        // Renaming a domain must not silently switch to a new empty document root.
        if previous.primary_domain != domain
            && spec.get("root").is_none()
            && previous.site_type != "proxy"
        {
            spec["root"] = old_spec
                .get("root")
                .cloned()
                .unwrap_or_else(|| json!(state.layout.sites_dir.join(&previous.primary_domain)));
        }
    }
    let mode =
        nginx::Deployment::from_spec(&spec).map_err(|e| ApiError::bad_request(e.to_string()))?;
    let paths = mode
        .paths(&state)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if mode == nginx::Deployment::System
        && req.enabled
        && (!paths.present() || !paths.enabled.is_dir())
    {
        return Err(ApiError::bad_request(
            "system Nginx with sites-enabled or conf.d directory is required",
        ));
    }
    spec["deployment"] = json!(mode);
    let default_docroot = state.layout.sites_dir.join(&domain);
    if site_type == "proxy" {
        let upstream = spec
            .get("proxy_pass")
            .and_then(Value::as_str)
            .unwrap_or("http://127.0.0.1:3000");
        nginx::normalize_upstream(upstream)
            .map_err(|err| ApiError::bad_request(err.to_string()))?;
    }
    if let Some(root) = spec.get("root").and_then(Value::as_str) {
        let resolved = nginx::resolve_docroot(Some(root), &default_docroot)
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
    let spec_json =
        serde_json::to_string(&spec).map_err(|err| ApiError::bad_request(err.to_string()))?;
    let now = Timestamp::now().as_second();

    let requested: std::collections::HashSet<&String> = std::iter::once(&domain)
        .chain(options.aliases.iter())
        .collect();
    let conflict = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT primary_domain,spec_json FROM websites WHERE id<>?1")?;
        let mut rows = stmt.query([req.id.unwrap_or(-1)])?;
        while let Some(r) = rows.next()? {
            let primary: String = r.get(0)?;
            let old: Value = serde_json::from_str(&r.get::<_, String>(1)?)?;
            let aliases = old["aliases"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str);
            for name in std::iter::once(primary.as_str()).chain(aliases) {
                if requested.iter().any(|n| n.eq_ignore_ascii_case(name)) {
                    return Ok(Some(name.to_owned()));
                }
            }
        }
        Ok(None)
    })?;
    if let Some(name) = conflict {
        return Err(ApiError::bad_request(format!(
            "domain already in use: {name}"
        )));
    }

    // A first save reserves a stable site id and remains available for retry.
    // An edit is kept in memory until Nginx accepts it.
    let id = if let Some(id) = req.id {
        id
    } else {
        state.db.with_conn(|c| {
            c.execute(
                "INSERT INTO websites (name, primary_domain, provider, site_type, enabled, remark, spec_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![name, domain, provider, site_type, req.enabled, req.remark, spec_json, now],
            )?;
            Ok(c.last_insert_rowid())
        })?
    };
    let site = apply::Site {
        id,
        revision: base_revision,
        custom_config: String::new(),
        name,
        primary_domain: domain,
        provider,
        site_type,
        enabled: req.enabled,
        remark: req.remark,
        spec,
    };
    let report = apply::apply_site(&state, &site).await;
    if let (Err(err), Some(_)) = (&report, req.id) {
        state.db.log_operation(
            "website",
            "edit",
            &site.primary_domain,
            &username,
            &client_ip(&headers),
            "failed",
        );
        return Err(ApiError::bad_request(err.clone()));
    }
    let ip = client_ip(&headers);
    state.db.log_operation(
        "website",
        "save",
        &site.primary_domain,
        &username,
        &ip,
        "success",
    );
    state.db.log_operation(
        "website",
        "apply",
        &site.primary_domain,
        &username,
        &ip,
        if report.is_ok() { "success" } else { "failed" },
    );
    ok_value(apply_outcome(
        id,
        None,
        report,
        state.dev_mode || cfg!(windows),
    ))
}

/// Flips `enabled` and applies. Like a save, an apply failure still answers 200.
pub async fn toggle_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    finish_change(async move {
        let mut updated = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        updated.enabled = !updated.enabled;
        let report = apply::apply_site(&state, &updated).await;
        let enabled = if report.is_ok() {
            updated.enabled
        } else {
            !updated.enabled
        };
        let ip = client_ip(&headers);
        let status = if report.is_ok() { "success" } else { "failed" };
        state.db.log_operation(
            "website",
            "toggle",
            &updated.primary_domain,
            &user.username,
            &ip,
            status,
        );
        state.db.log_operation(
            "website",
            "apply",
            &updated.primary_domain,
            &user.username,
            &ip,
            status,
        );
        ok_value(apply_outcome(
            id,
            Some(enabled),
            report,
            state.dev_mode || cfg!(windows),
        ))
    })
    .await
}

/// Re-applies the stored site. Unlike save and toggle, a failure answers 400.
pub async fn apply_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    finish_change(async move {
        let site = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        let report = apply::apply_site(&state, &site).await;
        let ip = client_ip(&headers);
        state.db.log_operation(
            "website",
            "apply",
            &site.primary_domain,
            &user.username,
            &ip,
            if report.is_ok() { "success" } else { "failed" },
        );
        let report = report.map_err(ApiError::bad_request)?;
        ok_value(apply_outcome(
            id,
            None,
            Ok(report),
            state.dev_mode || cfg!(windows),
        ))
    })
    .await
}

/// Removes the site's Nginx files first; the database rows go only once that succeeded.
pub async fn delete_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
) -> ApiResult {
    finish_change(async move {
        let site = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        if let Err(message) = apply::remove_site(&state, &site).await {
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
        state.db.log_operation(
            "website",
            "delete",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            "success",
        );
        ok_value(json!({ "deleted": id }))
    })
    .await
}

/// Read a bounded tail from one of the two Nginx files generated for this site.
pub async fn website_logs(
    State(state): State<AppState>,
    Path((_entrance, id, kind)): Path<(String, i64, String)>,
    _: AdminUser,
) -> ApiResult {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    if !matches!(kind.as_str(), "access" | "error") {
        return Err(ApiError::bad_request("expected access or error"));
    }
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let path = site
        .paths(&state)?
        .logs
        .join(format!("site-{id}.{kind}.log"));
    let metadata = match tokio::fs::symlink_metadata(&path).await {
        Ok(m) if m.is_file() => m,
        Ok(_) => return Err(ApiError::bad_request("not a regular site log")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return ok_value(json!({"lines":[],"size":0}));
        }
        Err(e) => return Err(ApiError::internal(e.to_string())),
    };
    let start = metadata.len().saturating_sub(256 * 1024);
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    file.seek(std::io::SeekFrom::Start(start))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut bytes = Vec::new();
    file.take(256 * 1024)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let text = String::from_utf8_lossy(&bytes);
    let lines = text
        .lines()
        .skip(usize::from(start > 0))
        .collect::<Vec<_>>();
    let mut response =
        ok_value(json!({"lines":&lines[lines.len().saturating_sub(500)..],"size":metadata.len()}))?;
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

pub async fn preview_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AuthUser(user): AuthUser,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    if !site.custom_config.is_empty() && !user.is_admin() {
        return Err(ApiError::forbidden(
            "manual configuration requires an administrator",
        ));
    }
    let config = apply::render(&state, &site).map_err(ApiError::bad_request)?;
    ok_value(json!({ "provider": site.provider, "config": config }))
}

pub async fn rewrite_presets(_: AuthUser) -> ApiResult {
    ok_json(crate::sites::presets::list_rewrite_presets())
}

pub async fn get_raw_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    _: AdminUser,
) -> ApiResult {
    let _guard = apply::lock().await;
    let site =
        apply::fetch_site(&state, id)?.ok_or_else(|| ApiError::not_found("website not found"))?;
    let (content, path, has_rollback) = crate::sites::workbench::read_raw_config(&state, &site)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_value(json!({
        "id": id,
        "path": path,
        "revision":crate::auth::sha256_hex(&content),
        "site_revision":site.revision,"custom_config":!site.custom_config.is_empty(),
        "content": content,
        "has_rollback": has_rollback
    }))
}

#[derive(Deserialize)]
pub struct SaveRawConfigRequest {
    site_revision: i64,
    revision: String,
    content: String,
}

pub async fn save_raw_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveRawConfigRequest>,
) -> ApiResult {
    finish_change(async move {
        let site = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        if site.revision != req.site_revision {
            return Err(ApiError::bad_request("website changed; reopen the editor"));
        }
        check_raw_revision(&state, &site, &req.revision)?;
        let res = crate::sites::workbench::save_raw_config(&state, &site, &req.content).await;
        state.db.log_operation(
            "website",
            "save",
            &format!("{}:raw_config", site.primary_domain),
            &user.username,
            &client_ip(&headers),
            if res.is_ok() { "success" } else { "failed" },
        );
        let config_path = res.map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "saved": true, "config_path": config_path }))
    })
    .await
}

#[derive(Deserialize)]
pub struct RollbackRequest {
    site_revision: i64,
    revision: String,
}

fn check_raw_revision(
    state: &AppState,
    site: &apply::Site,
    revision: &str,
) -> Result<(), ApiError> {
    let (content, _, _) = crate::sites::workbench::read_raw_config(state, site)?;
    if crate::auth::sha256_hex(content) != revision {
        return Err(ApiError::bad_request(
            "Nginx configuration changed; reopen before writing",
        ));
    }
    Ok(())
}

pub async fn rollback_config(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<RollbackRequest>,
) -> ApiResult {
    finish_change(async move {
        let site = apply::fetch_site(&state, id)?
            .ok_or_else(|| ApiError::not_found("website not found"))?;
        if site.revision != req.site_revision {
            return Err(ApiError::bad_request("website changed; reopen the editor"));
        }
        check_raw_revision(&state, &site, &req.revision)?;
        let res = crate::sites::workbench::rollback_raw_config(&state, &site).await;
        state.db.log_operation(
            "website",
            "revert",
            &site.primary_domain,
            &user.username,
            &client_ip(&headers),
            if res.is_ok() { "success" } else { "failed" },
        );
        let config_path = res.map_err(|e| ApiError::bad_request(e.to_string()))?;
        ok_value(json!({ "rolled_back": true, "config_path": config_path }))
    })
    .await
}

/// The body of a save or toggle response. `enabled` is only reported by toggle.
fn apply_outcome(
    id: i64,
    enabled: Option<bool>,
    report: Result<ApplyReport, String>,
    simulated: bool,
) -> Value {
    let mut body = match report {
        Ok(r) => json!({
            "id": id,
            "applied": true,
            "apply_status": "applied",
            "apply_error": "",
            "config_path": r.config_path,
            "applied_at": r.applied_at
        }),
        Err(err) => json!({
            "id": id,
            "applied": false,
            "apply_status": "error",
            "apply_error": err,
            "config_path": "",
            "applied_at": 0
        }),
    };
    body["simulated"] = json!(simulated);
    if let Some(enabled) = enabled {
        body["enabled"] = json!(enabled);
    }
    body
}
