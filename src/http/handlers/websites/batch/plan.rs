//! Freeze the selection that the operator reviewed. Never resolve a retry by name.
use super::super::groups;
use super::import::{self, NewSite, check_import_directory};
use crate::{
    catalog::fastcgi,
    sites::{
        apply::{self, Site},
        engine::{self, Binding},
        maintenance::Maintenance,
        nginx,
    },
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Operation {
    Create {
        kind: String,
        php: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fastcgi_pool: Option<String>,
        group_id: Option<i64>,
        engine: Option<Binding>,
    },
    Group {
        group_id: i64,
    },
    Enable,
    Disable,
    Apply,
    Php {
        php: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fastcgi_pool: Option<String>,
    },
    Https {
        enabled: bool,
    },
    Certificate {
        certificate_id: i64,
        fingerprint: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        force_https: Option<bool>,
    },
    Maintenance {
        maintenance: Maintenance,
    },
    Resume,
    Delete,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: i64,
    revision: i64,
    domain: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    operation: Operation,
    #[serde(default)]
    sites: Vec<Target>,
    #[serde(default)]
    entries: Vec<NewSite>,
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(super) enum Stage {
    Pending,
    Running,
    Success,
    Failed,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Row {
    pub domain: String,
    pub line: Option<usize>,
    pub stage: Stage,
    pub error: String,
    pub retried_by: Option<i64>,
    target: Option<Target>,
    entry: Option<NewSite>,
}

fn set_redirect(site: &mut Site, enabled: bool) {
    site.spec["force_https"] = json!(enabled);
    if let Some(policy) = site.spec["ssl_policy"].as_object_mut() {
        policy.insert(
            if enabled { "disable_http" } else { "preload" }.to_owned(),
            json!(false),
        );
    }
}

impl Row {
    fn pending(domain: String, target: Option<Target>, entry: Option<NewSite>) -> Self {
        Self {
            domain,
            line: entry.as_ref().map(|item| item.line),
            stage: Stage::Pending,
            error: String::new(),
            retried_by: None,
            target,
            entry,
        }
    }

    pub fn view(&self) -> serde_json::Value {
        json!({"domain":self.domain, "id":self.target.as_ref().map(|v|v.id),
            "line":self.line, "stage":self.stage, "error":self.error, "retried_by":self.retried_by})
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    pub operation: Operation,
    pub rows: Vec<Row>,
}

impl Target {
    fn current(&self, state: &AppState) -> Result<Site> {
        let site = apply::fetch_site(state, self.id)?.context("website no longer exists")?;
        ensure!(
            site.revision == self.revision && site.primary_domain == self.domain,
            "website changed; refresh and select it again"
        );
        Ok(site)
    }
}

// An omitted pool keeps the site's isolation across PHP versions. Only an explicit
// selection of the default pool on a single site may remove that binding.
fn selected_pool<'a>(site: &'a Site, requested: Option<&'a str>) -> &'a str {
    requested.unwrap_or_else(|| site.spec["fastcgi_pool"].as_str().unwrap_or_default())
}

impl Request {
    pub(super) async fn plan(mut self, state: &AppState) -> Result<Plan> {
        let mut rows = Vec::new();
        if let Operation::Create {
            kind,
            php,
            fastcgi_pool,
            group_id,
            engine,
        } = &mut self.operation
        {
            let kind = kind.as_str();
            ensure!(self.sites.is_empty(), "unexpected website selection");
            let (entries, issues) = import::check(state, kind, self.entries).await?;
            if let Some(issue) = issues.first() {
                anyhow::bail!("{}", issue.message());
            }
            *engine = Some(engine::require_running(state, kind, engine.as_ref()).await?);
            // Pin the default at submission so a later default cannot redirect a retry.
            *group_id = Some(groups::resolve(state, *group_id)?.unwrap_or(0));
            if kind == "php" {
                let runtime = php.as_deref().context("choose PHP-FPM")?;
                if let Some(pool) = fastcgi_pool.as_deref().filter(|p| !p.is_empty()) {
                    ensure!(
                        entries.len() == 1,
                        "a dedicated FastCGI pool can serve only one website"
                    );
                    fastcgi::check_pool_owner(state, runtime, pool, None)?;
                }
                fastcgi::check_assignment_for(state, runtime, fastcgi_pool.as_deref()).await?;
            } else {
                ensure!(
                    php.is_none() && fastcgi_pool.is_none(),
                    "unexpected PHP runtime"
                );
            }
            for entry in entries {
                rows.push(Row::pending(entry.domain.clone(), None, Some(entry)));
            }
        } else {
            ensure!(
                self.entries.is_empty() && (1..=100).contains(&self.sites.len()),
                "select 1 to 100 existing sites"
            );
            match &mut self.operation {
                Operation::Group { group_id } => {
                    groups::resolve(state, Some(*group_id))?;
                }
                Operation::Php { fastcgi_pool, .. } => {
                    ensure!(
                        fastcgi_pool.is_none() || self.sites.len() == 1,
                        "select a pool when editing a single site"
                    );
                }
                Operation::Certificate {
                    certificate_id,
                    fingerprint,
                    ..
                } => {
                    ensure!(
                        *certificate_id > 0
                            && fingerprint.len() == 64
                            && fingerprint.bytes().all(|b| b.is_ascii_hexdigit()),
                        "select a valid certificate"
                    );
                    fingerprint.make_ascii_lowercase();
                }
                Operation::Maintenance { maintenance } => {
                    ensure!(maintenance.enabled, "use resume to end maintenance");
                    maintenance.validate()?;
                }
                _ => {}
            }
            let mut ids = HashSet::new();
            for target in self.sites {
                ensure!(
                    target.id > 0
                        && ids.insert(target.id)
                        && target.revision >= 0
                        && (nginx::normalize_site_domain(&target.domain)
                            .is_ok_and(|name| name == target.domain)
                            || nginx::normalize_stream_name(&target.domain)
                                .is_ok_and(|name| name == target.domain)),
                    "invalid or duplicate site selection"
                );
                rows.push(Row::pending(target.domain.clone(), Some(target), None));
            }
        }
        let plan = Plan {
            operation: self.operation,
            rows,
        };
        plan.operation.check_php_targets(state, &plan.rows).await?;
        Ok(plan)
    }
}

impl Operation {
    async fn check_php_targets(&self, state: &AppState, rows: &[Row]) -> Result<()> {
        let Self::Php { php, fastcgi_pool } = self else {
            return Ok(());
        };
        let registry = state.db.with_conn(|c| Ok(fastcgi::Registry::load(c)?))?;
        let mut pools = std::collections::HashMap::new();
        let mut sockets = Vec::with_capacity(rows.len());
        for row in rows {
            let target = row.target.as_ref().context("missing site identity")?;
            let site = target.current(state).with_context(|| row.domain.clone())?;
            ensure!(site.site_type == "php", "{}: not a PHP site", row.domain);
            ensure!(
                site.custom_config.is_empty(),
                "{}: review custom configuration first",
                row.domain
            );
            let pool = selected_pool(&site, fastcgi_pool.as_deref());
            if !pool.is_empty() {
                if let Some(first) = pools.insert(pool.to_owned(), &row.domain) {
                    anyhow::bail!(
                        "{first} and {} would share dedicated FastCGI pool {pool}",
                        row.domain
                    );
                }
                fastcgi::check_pool_owner(state, php, pool, Some(site.id))?;
            }
            let endpoint = registry.endpoint(&state.layout.root, php, Some(pool))?;
            sockets.push((&row.domain, endpoint));
        }
        let endpoints = sockets.iter().map(|(_, socket)| socket.clone()).collect();
        let ready = fastcgi::listening(endpoints).await;
        for (domain, endpoint) in sockets {
            ensure!(
                ready.contains(&endpoint.path),
                "{domain}: FastCGI container or listener unavailable at {}",
                endpoint.path.display()
            );
        }
        Ok(())
    }

    pub(super) async fn guard_runtime(
        &self,
        state: &AppState,
        rows: &[Row],
    ) -> Result<Option<tokio::sync::OwnedMutexGuard<()>>> {
        // A single verified web server for the whole import. Match the lifecycle
        // lock order, and release the site lock between individual publications.
        let server = if let Self::Create { kind, engine, .. } = self {
            let binding = engine
                .as_ref()
                .context("recreate the batch to confirm its web server")?;
            let app = crate::ops::lock_resource(&format!("app:{}", binding.package)).await;
            let _sites = apply::lock().await;
            apply::check_new_engine(state, kind, binding).await?;
            Some(app)
        } else {
            None
        };
        // Retried jobs come from a stored plan. Check the exact destination again
        // before taking any action on the first website.
        if let Self::Create {
            php: Some(php),
            fastcgi_pool,
            ..
        } = self
        {
            fastcgi::check_assignment_for(state, php, fastcgi_pool.as_deref()).await?;
        }
        self.check_php_targets(state, rows).await?;
        Ok(server)
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::Create { .. } => "create",
            Self::Group { .. } => "group",
            Self::Enable => "enable",
            Self::Disable => "disable",
            Self::Apply => "apply",
            Self::Php { .. } => "php",
            Self::Https { enabled: true } => "https",
            Self::Https { enabled: false } => "http",
            Self::Certificate { .. } => "certificate",
            Self::Maintenance { .. } => "maintenance",
            Self::Resume => "resume",
            Self::Delete => "delete",
        }
    }

    fn check_configuration(&self, state: &AppState, site: &Site) -> Result<()> {
        if site.site_type == "stream" {
            ensure!(
                matches!(
                    self,
                    Self::Enable | Self::Disable | Self::Apply | Self::Group { .. } | Self::Delete
                ),
                "HTTP settings cannot be applied to stream proxies"
            );
        }
        if !site.custom_config.is_empty() {
            ensure!(
                matches!(
                    self,
                    Self::Enable | Self::Disable | Self::Apply | Self::Delete
                ),
                "custom Nginx configuration requires individual review"
            );
        } else if let Some(content) =
            apply::actual_config(state, site).map_err(anyhow::Error::msg)?
        {
            ensure!(
                apply::matches_managed(state, site, &content),
                "Nginx file changed; review the configuration first"
            );
        }
        Ok(())
    }

    /// Called under the site lock, separately for every row. If publication fails
    /// after reservation, remember the draft ID so retry never creates a second site.
    pub async fn execute(&self, state: &AppState, row: &mut Row) -> Result<()> {
        if row.target.is_none() {
            let Self::Create {
                kind,
                php,
                fastcgi_pool,
                group_id,
                engine,
            } = self
            else {
                anyhow::bail!("missing site identity")
            };
            let draft = row
                .entry
                .as_ref()
                .context("missing import data")?
                .reserve(
                    state,
                    kind,
                    php.as_deref(),
                    fastcgi_pool.as_deref(),
                    engine.as_ref().context("missing batch web server")?,
                    groups::resolve(state, Some(group_id.unwrap_or(0)))?,
                )
                .await?;
            row.target = Some(Target {
                id: draft.id,
                revision: draft.revision,
                domain: draft.primary_domain,
            });
            row.entry = None;
        }
        let target = row.target.as_ref().context("missing site identity")?;
        let mut site = target.current(state)?;
        if !matches!(self, Self::Group { .. }) {
            self.check_configuration(state, &site)?;
        }
        match self {
            Self::Group { group_id } => return groups::move_site(state, &site, *group_id),
            Self::Create { .. } => {
                ensure!(
                    !site.enabled,
                    "website already enabled; review it individually"
                );
                // A failed attempt can leave a disabled draft. Check its directory
                // again before retrying, even if its database revision hasn't changed.
                if site.site_type != "proxy" {
                    let root =
                        super::super::document_root(state, &site.primary_domain, &site.spec)?;
                    check_import_directory(&root)?;
                }
                site.enabled = true;
            }
            Self::Enable => site.enabled = true,
            Self::Disable => site.enabled = false,
            Self::Apply => {}
            Self::Php {
                php,
                fastcgi_pool: requested_pool,
            } => {
                ensure!(site.site_type == "php", "not a PHP site");
                let pool = selected_pool(&site, requested_pool.as_deref()).to_owned();
                fastcgi::check_pool_owner(state, php, &pool, Some(site.id))?;
                if !site.enabled || site.in_maintenance() {
                    fastcgi::check_assignment_for(state, php, Some(&pool)).await?;
                } else {
                    // Publication checks the listener for enabled sites.
                    fastcgi::socket_for(state, php, Some(&pool))?;
                }
                site.spec["php"] = json!(php);
                site.spec["fastcgi_pool"] = json!(pool);
            }
            Self::Https { enabled } => {
                ensure!(
                    !*enabled
                        || site.spec["certificate_id"]
                            .as_i64()
                            .is_some_and(|id| id > 0),
                    "no certificate bound to this website"
                );
                set_redirect(&mut site, *enabled);
            }
            Self::Certificate {
                certificate_id,
                fingerprint,
                force_https,
            } => {
                site.spec["certificate_id"] = json!(certificate_id);
                if let Some(force_https) = force_https {
                    set_redirect(&mut site, *force_https);
                }
                apply::bind_certificate(state, &site, fingerprint)
                    .await
                    .map_err(anyhow::Error::msg)?;
                return Ok(());
            }
            Self::Maintenance { maintenance } => {
                ensure!(site.enabled, "website is disabled");
                site.spec["maintenance"] = json!(maintenance);
            }
            Self::Resume => {
                ensure!(site.in_maintenance(), "website is not in maintenance");
                site.spec["maintenance"]["enabled"] = json!(false);
            }
            Self::Delete => {
                super::super::ownership::ensure_no_children(state, site.id)?;
                ensure!(
                    super::super::details::plans(state, &site)?.is_empty(),
                    "website has backup schedules, review it individually"
                );
                return apply::remove_site(state, &site)
                    .await
                    .map_err(anyhow::Error::msg);
            }
        }
        apply::apply_site(state, &site)
            .await
            .map_err(anyhow::Error::msg)?;
        Ok(())
    }
}
