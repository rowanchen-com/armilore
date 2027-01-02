//! Website clones have independent roots, configuration files and optional databases.
//! A clone is always reserved disabled. An incomplete clone is never made live.
use super::{check_site_conflicts, document_root, provision};
use crate::{
    databases::duplicate as database,
    files::site_tree,
    http::{
        error::{ApiError, ApiResult, ok_value},
        extract::{AdminUser, client_ip},
    },
    sites::{
        apply::{self, Site},
        engine::{self, Binding},
        nginx,
    },
    state::AppState,
    tasks::{Cancelled, Control},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloneRequest {
    revision: i64,
    engine: Option<Binding>,
    domain: String,
    root: Option<String>,
    #[serde(default)]
    remark: String,
    aliases: Vec<String>,
    #[serde(default)]
    bindings: Vec<crate::sites::nginx::listeners::Binding>,
    files: bool,
    #[serde(default)]
    exclude_names: BTreeSet<String>,
    settings: bool,
    php: Option<String>,
    #[serde(default)]
    fastcgi_pool: Option<String>,
    database: Option<database::Request>,
    certificate_id: Option<i64>,
    #[serde(default)]
    force_https: bool,
    #[serde(default)]
    enable: bool,
}

struct Job {
    source: i64,
    task: i64,
    actor: String,
    ip: String,
}

impl CloneRequest {
    fn build(&self, state: &AppState, original: &Site) -> Result<Site> {
        ensure!(
            original.revision == self.revision,
            "source site changed; reopen the clone form"
        );
        let engine = self
            .engine
            .as_ref()
            .context("missing destination web server")?;
        ensure!(self.remark.chars().count() <= 2000, "remark is too long");
        let kind = &original.site_type;
        ensure!(
            kind != "stream",
            "create a new stream proxy with distinct ports"
        );
        let proxy = kind == "proxy";
        ensure!(!proxy || !self.files, "a proxy site has no files to copy");
        ensure!(
            self.files || self.exclude_names.is_empty(),
            "file exclusions require copying files"
        );
        ensure!(
            self.exclude_names.len() <= 64
                && self.exclude_names.iter().all(|name| {
                    !matches!(name.as_str(), "" | "." | "..")
                        && name.len() <= 255
                        && name.trim() == name
                        && !name.contains(['/', '\\', '*', '?'])
                        && !name.chars().any(char::is_control)
                }),
            "exclude up to 64 exact file or directory names without paths or wildcards"
        );
        ensure!(
            original.custom_config.is_empty() || (!self.settings && !self.enable),
            "manual configurations require a disabled clone with fresh settings"
        );
        ensure!(
            !self.enable
                || (self.settings
                    && !original.in_maintenance()
                    && (!self.files || kind != "php")
                    && self.database.is_none()),
            "review the cloned application configuration before enabling"
        );
        ensure!(
            self.domain.len() <= 100,
            "domain is too long for the site name"
        );
        let mut spec = json!({
            "aliases":self.aliases,"bindings":self.bindings,"provider_install_id":engine.install_id,
            "certificate_id":self.certificate_id,"force_https":self.force_https,
            "default_server":false,
        });
        if kind == "php" {
            let php = self.php.as_deref().context("select PHP-FPM")?;
            crate::catalog::fastcgi::socket_for(state, php, self.fastcgi_pool.as_deref())?;
            spec["php"] = json!(php);
            if let Some(pool) = self.fastcgi_pool.as_deref().filter(|v| !v.is_empty()) {
                ensure!(
                    crate::catalog::fastcgi::valid_pool_name(pool),
                    "invalid FastCGI pool name"
                );
                spec["fastcgi_pool"] = json!(pool);
            }
        }
        if proxy {
            spec["proxy_pass"] = json!(nginx::normalize_upstream(
                original.spec["proxy_pass"].as_str().unwrap_or("")
            )?);
            if let Some(project) = original.spec.get("project") {
                spec["project"] = project.clone();
            }
        }
        // Only declarative settings are portable. In particular, do not import paths,
        // raw configuration, aliases, database credentials or certificate selections.
        if self.settings {
            for key in [
                "run_dir",
                "indexes",
                "rewrite",
                "ipv6",
                "client_max_body_size",
                "proxy_rules",
                "hotlink",
                "basic_auth",
                "ip_filter",
                "rate_limit",
                "custom_headers",
                "cors",
                "real_ip",
                "ssl_policy",
            ] {
                if let Some(value) = original.spec.get(key) {
                    spec[key] = value.clone();
                }
            }
            if let Some(auth) = spec.get_mut("basic_auth").and_then(Value::as_object_mut) {
                auth.remove("password");
            }
            // Old host bindings and destinations need a review on the new domain.
            if let Some(rules) = original.spec["redirects"].as_array() {
                let mut copies = rules.clone();
                for rule in &mut copies {
                    rule["enabled"] = json!(false);
                }
                spec["redirects"] = json!(copies);
            }
        }
        if let Some(root) = &self.root {
            ensure!(!proxy, "a proxy site has no document root");
            spec["root"] = json!(root);
        }
        let options = nginx::SiteOptions::for_save(&mut spec, &self.domain, kind)?;
        let destination = engine::managed_paths(state, &engine.package, engine.install_id)?;
        nginx::listeners::Plan::for_engine(&options, destination.listeners)?;
        check_site_conflicts(state, None, &self.domain, &options.aliases, &spec, kind)?;
        if !proxy {
            let target = document_root(state, &self.domain, &spec)?;
            ensure!(
                target.parent() == Some(destination.site_dir.as_path()),
                "choose a directory directly inside the sites directory"
            );
            ensure!(
                matches!(target.symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound),
                "target directory already exists or cannot be checked"
            );
        }
        if let Some(db) = &self.database {
            ensure!(
                original.spec["database"]["profile"].as_str() == Some(db.profile.as_str())
                    && !db.profile.is_empty(),
                "source database binding changed"
            );
        }
        Ok(Site {
            id: 0,
            group_id: original.group_id,
            revision: 0,
            name: self.domain.clone(),
            primary_domain: self.domain.clone(),
            remark: self.remark.trim().to_string(),
            provider: engine.package.clone(),
            site_type: kind.clone(),
            enabled: true,
            custom_config: String::new(),
            spec,
        })
    }
}

pub async fn clone_website(
    State(state): State<AppState>,
    Path((_entrance, id)): Path<(String, i64)>,
    AdminUser(user): AdminUser,
    headers: HeaderMap,
    Json(mut request): Json<CloneRequest>,
) -> ApiResult {
    request.domain = nginx::normalize_site_domain(&request.domain)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let original = apply::fetch_site(&state, id)?
        .ok_or_else(|| ApiError::not_found("source site not found"))?;
    request.engine = Some(
        engine::require_running(&state, &original.site_type, request.engine.as_ref())
            .await
            .map_err(|e| ApiError::bad_request(e.to_string()))?,
    );
    request
        .build(&state, &original)
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let header = format!(
        "[clone start] {} → {}\n",
        original.primary_domain, request.domain
    );
    let task = crate::tasks::journal::reserve(
        &state.db,
        "website.clone",
        &request.domain,
        &header,
        "a clone task already exists for this domain",
    )
    .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let job = Job {
        source: id,
        task,
        actor: user.username,
        ip: client_ip(&headers),
    };
    tokio::spawn(async move {
        let target = request.domain.clone();
        let result = job.run(&state, request).await;
        let (status, output) = match result {
            Ok(()) => ("success", "[progress] 100\n".to_string()),
            Err(e) if e.is::<Cancelled>() => ("cancelled", "[clone cancelled]\n".to_owned()),
            Err(e) => ("failed", format!("{e:#}\n")),
        };
        crate::tasks::journal::finish(&state.db, task, status, &output);
        state
            .db
            .log_operation("website", "clone", &target, &job.actor, &job.ip, status);
    });
    ok_value(json!({"task_id":task}))
}

fn append_progress(db: &crate::db::Database, task: i64, percent: u8, message: &str) {
    // A scan or copy can take hours. Replace its current counts in place so
    // the task still includes the source, destination and completed stages.
    let marker = ["[clone scan] ", "[clone files] "]
        .into_iter()
        .find(|prefix| message.starts_with(*prefix));
    let line = format!("{message}\n[progress] {percent}\n");
    let result = db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET output=(CASE WHEN instr(output,?3)>0
                 THEN substr(output,1,instr(output,?3)-1) ELSE output END)||?2
             WHERE id=?1 AND status='running'",
            params![task, line, marker],
        )?;
        Ok(())
    });
    if let Err(err) = result {
        tracing::warn!("clone progress: {err}");
    }
}

impl Job {
    fn progress(&self, state: &AppState, percent: u8, message: &str) {
        append_progress(&state.db, self.task, percent, message);
    }

    async fn stage(
        &self,
        state: &AppState,
        original: &Site,
        proposed: &Site,
        request: &CloneRequest,
    ) -> Result<Option<site_tree::Tree>> {
        if original.site_type == "proxy" {
            return Ok(None);
        }
        let source = request
            .files
            .then(|| document_root(state, &original.primary_domain, &original.spec))
            .transpose()?;
        let root = proposed.paths(state)?.site_dir;
        let target = document_root(state, &proposed.primary_domain, &proposed.spec)?;
        let excluded = request.exclude_names.clone();
        let task = self.task;
        self.progress(state, 5, "[clone directory]");
        let db = state.db.clone();
        let tree = tokio::task::spawn_blocking(move || {
            site_tree::stage(
                &root,
                source.as_deref(),
                &target,
                &excluded,
                task,
                &|current, expected| {
                    let (stage, percent) = if let Some(total) = expected {
                        let units = u128::from(total.bytes) + u128::from(total.files);
                        let done = u128::from(current.bytes) + u128::from(current.files);
                        ("files", 10 + (40 * done / units.max(1)).min(40) as u8)
                    } else {
                        ("scan", 5)
                    };
                    append_progress(
                        &db,
                        task,
                        percent,
                        &format!("[clone {stage}] {} {}", current.files, current.bytes),
                    );
                },
            )
        })
        .await??;
        self.progress(
            state,
            50,
            &format!("[clone files] {} {}", tree.totals.files, tree.totals.bytes),
        );
        if tree.totals.skipped > 0 {
            self.progress(
                state,
                50,
                &format!("[clone skipped] {}", tree.totals.skipped),
            );
        }
        Ok(Some(tree))
    }

    async fn run(&self, state: &AppState, mut request: CloneRequest) -> Result<()> {
        let mut control = Control::register(self.task)?;
        self.progress(state, 2, "[clone check]");
        let check = async {
            let _sites = apply::lock().await;
            let source = apply::fetch_site(state, self.source)?.context("source site removed")?;
            let proposed = request.build(state, &source)?;
            apply::check_before_provision(state, &proposed)
                .await
                .map_err(anyhow::Error::msg)?;
            Ok::<_, anyhow::Error>((source, proposed))
        };
        let (source, proposed) = tokio::select! {
            biased;
            _ = control.requested() => return Err(Cancelled.into()),
            result = check => result?,
        };
        let tree = self.stage(state, &source, &proposed, &request).await?;
        let enable = request.enable;
        // No changes to the destination have been made yet. Allow a cancel while
        // waiting on another backup, a site change, or database metadata queries.
        let prepare = async {
            let backup = if request.database.is_some() {
                Some(crate::ops::lock_resource("backup").await)
            } else {
                None
            };
            let sites = apply::lock().await;
            let original = apply::fetch_site(state, self.source)?.context("source site removed")?;
            let site = request.build(state, &original)?;
            apply::check_before_provision(state, &site)
                .await
                .map_err(anyhow::Error::msg)?;
            let db_lock = if request.database.is_some() {
                Some(crate::ops::lock_resource("database").await)
            } else {
                None
            };
            let plan = if let Some(db) = request.database.take() {
                self.progress(state, 55, "[clone schema]");
                let source = original.spec["database"]["name"]
                    .as_str()
                    .context("source database unavailable")?;
                Some(db.prepare(state, source).await?)
            } else {
                None
            };

            Ok::<_, anyhow::Error>((site, plan, (backup, sites, db_lock)))
        };
        let result = tokio::select! {
            biased;
            _ = control.requested() => Err(Cancelled.into()),
            ready = prepare => ready,
        };
        // Closing cancellation and observing a pending request share the same lock.
        let result = if control.close().is_some() {
            Err(Cancelled.into())
        } else {
            result
        };
        let (mut site, plan, _locks) = match result {
            Ok(ready) => ready,
            Err(err) => {
                if let Some(tree) = tree {
                    tokio::task::spawn_blocking(move || drop(tree)).await?;
                }
                return Err(err);
            }
        };
        self.progress(state, 60, "[clone reserve]");
        let id = if let Some(tree) = tree {
            let state = state.clone();
            let reservation = site.clone();
            tokio::task::spawn_blocking(move || {
                tree.publish(|| provision::reserve(&state, &reservation, false))
            })
            .await??
        } else {
            provision::reserve(state, &site, false)?
        };
        site.id = id;
        site.enabled = enable;
        let result = self.finish(state, &mut site, plan).await;
        if let Err(err) = &result {
            let reason = format!("Clone #{id} retained disabled. {err:#}");
            apply::record_error(state, id, &reason)?;
            self.progress(state, 90, &format!("[clone retained] #{id}"));
        }
        result
    }

    async fn finish(
        &self,
        state: &AppState,
        site: &mut Site,
        plan: Option<database::Plan>,
    ) -> Result<()> {
        if let Some(plan) = plan {
            self.progress(
                state,
                70,
                &format!("[clone database] {} / {}", plan.profile, plan.database),
            );
            plan.copy_database(state, &self.actor, &self.ip).await?;
            site.spec["database"] = json!({"profile":plan.profile,"name":plan.database});
            // Record the copied database before attempting grants or Nginx publication.
            state
                .db
                .with_conn(|c| {
                    let rows = c.execute(
                        "UPDATE websites SET spec_json=?2,revision=revision+1,updated_at=unixepoch()
                         WHERE id=?1 AND revision=?3 AND enabled=0",
                        params![site.id, site.spec.to_string(), site.revision],
                    )?;
                    ensure!(rows == 1, "site changed while copying database");
                    Ok(())
                })
                .with_context(|| {
                    format!(
                        "database {} / {} copied but its binding could not be saved",
                        plan.profile, plan.database
                    )
                })?;
            site.revision += 1;
            plan.grant_account(state, &self.actor, &self.ip).await?;
        }
        self.progress(state, 90, "[clone apply]");
        apply::apply_site(state, site)
            .await
            .map_err(anyhow::Error::msg)?;
        self.progress(
            state,
            99,
            if site.enabled {
                "[clone enabled]"
            } else {
                "[clone disabled]"
            },
        );
        Ok(())
    }
}
