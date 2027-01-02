//! Validate a website definition, reserve its dependencies and apply it under the site lock.
use super::{apply_outcome, check_site_conflicts, finish_site_change, groups, provision};
use crate::catalog::fastcgi;
use crate::host::projects;
use crate::http::error::{ApiError, ApiResult, ok_value};
use crate::http::extract::{AdminUser, client_ip};
use crate::sites::{apply, nginx};
use crate::state::AppState;
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub(super) struct SaveWebsiteRequest {
    group_id: Option<i64>,
    revision: Option<i64>,
    config_revision: Option<String>,
    plan_revision: Option<String>,
    #[serde(default)]
    regenerate: bool,
    id: Option<i64>,
    name: String,
    primary_domain: String,
    #[serde(default)]
    provider: String,
    provider_install_id: Option<i64>,
    #[serde(default = "default_site_type")]
    site_type: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    remark: String,
    #[serde(default)]
    spec: Value,
    #[serde(default = "default_true")]
    initialize_pages: bool,
    #[serde(default)]
    open_ports: std::collections::BTreeSet<u16>,
    create_database: Option<provision::SiteDatabase>,
    project: Option<projects::Target>,
}

fn default_site_type() -> String {
    "static".into()
}
fn default_true() -> bool {
    true
}

/// A failed first deployment remains editable. Failed edits keep the saved definition.
pub(super) async fn save_website(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(req): Json<SaveWebsiteRequest>,
) -> ApiResult {
    let site_id = req.id;
    check_application(&state, &req).await.inspect_err(|err| {
        tracing::warn!(?site_id, reason = %err.message, "website application check failed");
    })?;
    let system = project_guard(&req).await;
    finish_site_change(async move {
        let _system = system;
        save_locked(state, user.username, headers, req)
            .await
            .inspect_err(|err| {
                tracing::warn!(?site_id, reason = %err.message, "website save failed");
            })
    })
    .await
}

// Catalog reads can wait for a checkout or systemd. Do this before acquiring
// the site lock. The writer still verifies the saved website revision.
async fn check_application(state: &AppState, req: &SaveWebsiteRequest) -> Result<(), ApiError> {
    if req.project.is_some() || req.spec["deployment_target_key"].is_null() {
        return Ok(());
    }
    let previous = req
        .id
        .map(|id| apply::fetch_site(state, id))
        .transpose()?
        .flatten();
    super::targets::check_deployment(state, previous.as_ref(), &req.site_type, &req.spec)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))
}

// Project mutations take the system lock. Take it before the website lock,
// and keep both until the switch or its compensating reload has finished.
async fn project_guard(req: &SaveWebsiteRequest) -> Option<tokio::sync::OwnedMutexGuard<()>> {
    if req.project.is_some() {
        Some(crate::ops::lock_resource("system").await)
    } else {
        None
    }
}

pub(super) async fn review_website(
    State(state): State<AppState>,
    _: AdminUser,
    Json(req): Json<SaveWebsiteRequest>,
) -> ApiResult {
    if req.id.is_none() || req.create_database.is_some() {
        return Err(ApiError::bad_request(
            "select an existing website to review",
        ));
    }
    check_application(&state, &req).await?;
    let _system = project_guard(&req).await;
    let _guard = apply::lock().await;
    let draft = resolve(&state, req).await?;
    let current = draft
        .current
        .ok_or_else(|| ApiError::not_found("website not found"))?;
    let plan = apply::review_change(&state, &draft.site)
        .await
        .inspect_err(|reason| {
            tracing::warn!(site_id = draft.site.id, %reason, "website configuration review failed");
        })
        .map_err(ApiError::bad_request)?;
    let health = draft
        .site
        .check_project()
        .await
        .map_err(ApiError::bad_request)?;
    ok_value(json!({
        "current": if current.on_disk { &current.content } else { "" },
        "config_revision": current.revision,
        "manual": !current.managed,
        "auth_changed": draft.auth_changed,
        "health": health,
        "plan": plan,
    }))
}

struct Draft {
    site: apply::Site,
    current: Option<apply::ConfigView>,
    auth_changed: bool,
    open_ports: std::collections::BTreeSet<u16>,
    create_database: Option<provision::SiteDatabase>,
}

/// All form and workbench validation stops here, before database reservation,
/// file writes, audit entries or any change to the web server.
async fn resolve(state: &AppState, mut req: SaveWebsiteRequest) -> Result<Draft, ApiError> {
    let mut site_type = nginx::normalize_site_type(&req.site_type)
        .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let domain = if site_type == "stream" {
        nginx::normalize_stream_name(&req.primary_domain)
    } else {
        nginx::normalize_site_domain(&req.primary_domain)
    }
    .map_err(|err| ApiError::bad_request(err.to_string()))?;
    let mut spec = if req.spec.is_null() {
        json!({})
    } else if req.spec.is_object() {
        std::mem::take(&mut req.spec)
    } else {
        return Err(ApiError::bad_request("spec must be an object"));
    };
    if spec.get("deployment").is_some() {
        return Err(ApiError::bad_request("select a web server installation"));
    }
    let previous = if let Some(id) = req.id {
        Some(
            apply::fetch_site(state, id)?
                .ok_or_else(|| ApiError::not_found("website not found"))?,
        )
    } else {
        None
    };
    super::targets::resolve_subsite(state, previous.as_ref(), &mut site_type, &mut spec)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let base_revision = previous.as_ref().map_or(0, |site| site.revision);
    if let Some(target) = &req.project {
        if site_type != "proxy"
            || !req.enabled
            || (req.id.is_some() && req.create_database.is_some())
        {
            return Err(ApiError::bad_request(
                "select an active reverse proxy for project publication",
            ));
        }
        let (binding, project) =
            projects::resolve(target).map_err(|err| ApiError::conflict(err.to_string()))?;
        // A project switch changes only the destination. Keep certificates,
        // access rules, additional routes and website metadata on the server.
        if let Some(old) = &previous {
            if old.site_type != "proxy"
                || !old.enabled
                || old.primary_domain != domain
                || !old.custom_config.is_empty()
                || old.in_maintenance()
            {
                return Err(ApiError::conflict(
                    "select an enabled, managed proxy outside maintenance mode",
                ));
            }
            if old.spec["project"]["id"].as_str() == Some(binding.id.as_str()) {
                return Err(ApiError::conflict("website already uses this project"));
            }
            req.name = old.name.clone();
            req.remark = old.remark.clone();
            spec = old.spec.clone();
        } else {
            // New project sites share the normal domain and TLS checks below.
            // The project supplies the entire route, including its identity.
            if let Some(options) = spec.as_object_mut() {
                options.retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "aliases"
                            | "bindings"
                            | "certificate_id"
                            | "force_https"
                            | "ipv6"
                            | "database"
                            | "root"
                    )
                });
            }
        }
        if let Some(options) = spec.as_object_mut() {
            options.remove("deployment_target_key");
        }
        apply::project::link(&mut spec, previous.as_ref(), binding, &project)
            .map_err(ApiError::bad_request)?;
    } else {
        apply::project::preserve(&mut spec, &site_type, previous.as_ref())
            .map_err(ApiError::bad_request)?;
    }
    let requested = req.provider.trim();
    let provider = if let Some(old) = &previous {
        if (!requested.is_empty() && requested != old.provider)
            || req
                .provider_install_id
                .is_some_and(|id| Some(id) != old.spec["provider_install_id"].as_i64())
        {
            return Err(ApiError::conflict(
                "cannot change a website's server in place",
            ));
        }
        spec["provider_install_id"] = old.spec["provider_install_id"].clone();
        old.provider.clone()
    } else {
        let expected = crate::sites::engine::Binding {
            package: requested.to_owned(),
            install_id: req
                .provider_install_id
                .ok_or_else(|| ApiError::bad_request("select a web server installation"))?,
        };
        let binding = crate::sites::engine::require_running(state, &site_type, Some(&expected))
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        spec["provider_install_id"] = json!(binding.install_id);
        binding.package
    };
    if let Some(old) = &previous {
        if (old.site_type == "stream") != (site_type == "stream") {
            return Err(ApiError::bad_request(
                "change the website type by creating a new website",
            ));
        }
        if req.revision != Some(old.revision) {
            return Err(ApiError::bad_request("website changed; reopen the form"));
        }
        if old.in_maintenance() && spec.pointer("/maintenance/enabled").is_none() {
            spec["maintenance"] = old.spec["maintenance"].clone();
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
    if spec.get("create_database").is_some() {
        return Err(ApiError::bad_request(
            "database creation belongs outside the saved spec",
        ));
    }
    let provisioning = req.create_database.is_some();
    if provisioning
        && (site_type == "stream"
            || req.id.is_some()
            || !req.enabled
            || !spec["database"].is_null())
    {
        return Err(ApiError::bad_request(
            "create a database only with a new enabled site and no existing binding",
        ));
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
            let expected = binding
                .get("expected")
                .cloned()
                .map(serde_json::from_value)
                .transpose()?;
            crate::databases::verify_site_database(state, &profile, &name, expected)
                .await
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
        }
        spec["database"] = normalized;
    }
    // Only a fresh, empty website gets templates. A request cannot ask us
    // to seed an existing website again by replaying an old spec.
    if let Some(object) = spec.as_object_mut() {
        object.remove("initial_pages");
        object.remove("default_404");
    }
    let options = nginx::SiteOptions::for_save(&mut spec, &domain, &site_type)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let engine = crate::sites::engine::managed_paths(
        state,
        &provider,
        spec["provider_install_id"]
            .as_i64()
            .ok_or_else(|| ApiError::bad_request("missing web server installation"))?,
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let listeners = nginx::listeners::Plan::for_engine(&options, engine.listeners)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if !req.open_ports.is_empty() {
        if previous.is_some()
            || !req.enabled
            || site_type == "stream"
            || options.bindings.is_empty()
        {
            return Err(ApiError::bad_request(
                "only a new active website can open firewall ports",
            ));
        }
        if !req.open_ports.iter().all(|port| listeners.listens(*port)) {
            return Err(ApiError::bad_request(
                "only website listener ports may be opened",
            ));
        }
        if engine.listeners.bind_host.to_canonical().is_loopback() {
            return Err(ApiError::bad_request(
                "cannot open firewall ports for a loopback-only website",
            ));
        }
    }
    if options.maintenance.enabled
        && previous
            .as_ref()
            .is_some_and(|old| !old.custom_config.is_empty())
    {
        return Err(ApiError::bad_request(
            "restore managed Nginx configuration before enabling maintenance",
        ));
    }
    if site_type == "php" {
        let unchanged = previous.as_ref().is_some_and(|old| {
            old.site_type == "php"
                && old.spec["php"].as_str() == Some(options.php.as_str())
                && old.spec["fastcgi_pool"].as_str().unwrap_or("") == options.fastcgi_pool
        });
        if !unchanged {
            fastcgi::check_assignment_for(state, &options.php, Some(options.fastcgi_pool.as_str()))
                .await
                .map_err(|e| ApiError::bad_request(e.to_string()))?;
        }
    }
    if let Some(previous) = &previous {
        let old_spec = &previous.spec;
        // Renaming a domain must not silently switch to a new empty document root.
        if previous.primary_domain != domain
            && spec.get("root").is_none()
            && !matches!(previous.site_type.as_str(), "proxy" | "stream")
        {
            spec["root"] = old_spec.get("root").cloned().unwrap_or_else(|| {
                json!(
                    engine
                        .site_dir
                        .join(crate::sites::nginx::site_folder(&previous.primary_domain))
                )
            });
        }
    }
    if !matches!(site_type.as_str(), "proxy" | "stream") {
        let root = super::document_root(state, &domain, &spec)
            .map_err(|e| ApiError::bad_request(e.to_string()))?;
        if let Some(old) = &previous {
            if old.site_type != "proxy"
                && root == super::document_root(state, &old.primary_domain, &old.spec)?
                && old.spec["run_dir"].as_str().unwrap_or("") == options.run_dir
            {
                for key in ["initial_pages", "default_404"] {
                    if old.spec[key] == true {
                        spec[key] = json!(true);
                    }
                }
            }
        } else if req.initialize_pages
            && spec["subsite_parent_id"].is_null()
            && crate::sites::defaults::Page::index(&site_type, &options.indexes).is_some()
            && (!root.exists() || root.read_dir().is_ok_and(|mut dir| dir.next().is_none()))
        {
            spec["initial_pages"] = json!(true);
            spec["default_404"] = json!(true);
        }
    }
    if site_type == "proxy" {
        let upstream = spec
            .get("proxy_pass")
            .and_then(Value::as_str)
            .ok_or_else(|| ApiError::bad_request("proxy_pass is required"))?;
        nginx::normalize_upstream(upstream)
            .map_err(|err| ApiError::bad_request(err.to_string()))?;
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
    check_site_conflicts(
        state,
        previous.as_ref(),
        &domain,
        &options.aliases,
        &spec,
        &site_type,
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?;

    let group_id = if let Some(existing) = &previous {
        if req.group_id.is_some() {
            return Err(ApiError::bad_request(
                "move existing websites using the group action",
            ));
        }
        existing.group_id
    } else {
        groups::resolve(state, req.group_id).map_err(|e| ApiError::bad_request(e.to_string()))?
    };
    let site = apply::Site {
        group_id,
        id: req.id.unwrap_or_default(),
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
    let current = previous
        .as_ref()
        .map(|old| apply::inspect_config(state, old))
        .transpose()
        .map_err(ApiError::bad_request)?;
    if req.project.is_some()
        && current
            .as_ref()
            .is_some_and(|view| !view.managed || !view.on_disk)
    {
        return Err(ApiError::conflict(
            "restore the managed website configuration before switching projects",
        ));
    }
    if let Some(expected) = req.config_revision.as_deref()
        && current
            .as_ref()
            .is_none_or(|view| view.revision != expected)
    {
        return Err(ApiError::conflict(
            "Nginx configuration changed; reopen before writing",
        ));
    }
    let auth_changed = previous.as_ref().is_some_and(|old| {
        old.spec["basic_auth"]["htpasswd_entry"]
            .as_str()
            .unwrap_or_default()
            != site.spec["basic_auth"]["htpasswd_entry"]
                .as_str()
                .unwrap_or_default()
    });
    Ok(Draft {
        site,
        current,
        auth_changed,
        open_ports: req.open_ports,
        create_database: req.create_database,
    })
}

async fn save_locked(
    state: AppState,
    username: String,
    headers: HeaderMap,
    mut req: SaveWebsiteRequest,
) -> ApiResult {
    let creating = req.id.is_none();
    let approved_manual =
        req.regenerate && req.config_revision.is_some() && req.plan_revision.is_some();
    let plan = req.plan_revision.take();
    if plan.is_some() && (creating || req.config_revision.is_none()) {
        return Err(ApiError::bad_request(
            "review requires a current website configuration",
        ));
    }
    let Draft {
        mut site,
        current,
        open_ports,
        create_database,
        ..
    } = resolve(&state, req).await?;
    if current.as_ref().is_some_and(|view| !view.managed) && !approved_manual {
        return Err(ApiError::conflict(
            "review the manual Nginx configuration before replacing it",
        ));
    }
    let expected = current.map(|view| apply::ExpectedConfig {
        revision: view.revision,
        plan,
    });
    let provisioning = create_database.is_some();
    let ip = client_ip(&headers);
    let grant_error = if creating {
        provision::reserve_new(&state, &mut site, create_database, &username, &ip).await?
    } else {
        None
    };
    let account_failed = grant_error.is_some();
    let report = match grant_error {
        Some(reason) => Err(reason),
        None => apply::apply_website_change(&state, &site, expected).await,
    };
    if let Err(err) = &report
        && !creating
    {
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
    let mut firewall_errors = Vec::new();
    if report.is_ok() {
        for port in open_ports {
            let op = crate::firewall::Operator::new(state.clone(), username.clone(), ip.clone());
            if let Err(error) = op.allow_website_port(port).await {
                firewall_errors.push(json!({"port":port, "error":error.to_string()}));
            }
        }
    }
    let mut outcome = apply_outcome(
        site.id,
        creating.then_some(site.enabled && report.is_ok()),
        report,
    );
    if !firewall_errors.is_empty() {
        outcome["firewall_errors"] = json!(firewall_errors);
    }
    if provisioning {
        outcome["database_created"] = json!(true);
        outcome["account_failed"] = json!(account_failed);
    }
    ok_value(outcome)
}
