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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        binding: Option<RuntimeBinding>,
    },
    Https {
        enabled: bool,
    },
    Certificate {
        certificate_id: i64,
        fingerprint: String,
        force_https: bool,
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

/// A migration started from an installed runtime must still reference the
/// reviewed installations when it runs, including a retry after a reinstall.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RuntimeBinding {
    source_id: i64,
    source: String,
    target_id: i64,
    #[serde(default)]
    reviewed_missing: Vec<String>,
}

impl RuntimeBinding {
    fn verify_identity(&self, c: &rusqlite::Connection, php: &str) -> Result<()> {
        let runtimes = fastcgi::Registry::load(c)?;
        ensure!(
            runtimes
                .get(&self.source)
                .is_some_and(|r| r.install_id == self.source_id)
                && runtimes
                    .get(php)
                    .is_some_and(|r| r.install_id == self.target_id),
            "runtime installation changed, refresh the selection"
        );
        Ok(())
    }

    fn idle_package(&self, state: &AppState, php: &str) -> Result<String> {
        ensure!(
            self.source != php && self.source_id != self.target_id,
            "choose two distinct managed runtimes"
        );
        state.db.with_conn(|c| {
            self.verify_identity(c, php)?;
            let package = c.query_row(
                "SELECT CASE WHEN COUNT(*)=2 AND COUNT(DISTINCT i.package)=1 THEN MIN(i.package) END
                 FROM app_installs i WHERE i.id IN (?1,?2)
                 AND i.deployment='standalone'
                 AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.status='running' AND t.package=i.package)",
                [self.source_id, self.target_id], |r| r.get::<_,Option<String>>(0)
            )?;
            package.context("runtime installation changed or busy, refresh the selection")
        })
    }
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
                Operation::Php {
                    php,
                    fastcgi_pool,
                    binding,
                } => {
                    ensure!(
                        fastcgi_pool.is_none() || self.sites.len() == 1 && binding.is_none(),
                        "select a pool when editing a single site"
                    );
                    if let Some(binding) = binding {
                        ensure!(
                            binding.reviewed_missing.len() <= 512
                                && binding.reviewed_missing.iter().all(|item| !item.is_empty()
                                    && item.len() <= 128
                                    && !item.chars().any(char::is_control)),
                            "invalid extension review"
                        );
                        binding.idle_package(state, php)?;
                    }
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
        plan.operation.check_switch(state, &plan.rows).await?;
        Ok(plan)
    }
}

impl Operation {
    async fn check_switch(&self, state: &AppState, rows: &[Row]) -> Result<()> {
        let Self::Php {
            php,
            fastcgi_pool,
            binding,
        } = self
        else {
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
            if let Some(from) = binding {
                ensure!(
                    site.spec["php"].as_str() == Some(from.source.as_str()),
                    "{}: website runtime changed",
                    row.domain
                );
            }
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
            let path = registry.endpoint(&state.layout.root, php, Some(pool))?;
            sockets.push((&row.domain, path));
        }
        let ready =
            fastcgi::listening(sockets.iter().map(|(_, path)| path.clone()).collect()).await;
        for (domain, path) in sockets {
            ensure!(
                ready.contains(&path),
                "{domain}: FastCGI is not accepting connections at {}",
                path.display()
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
        self.check_switch(state, rows).await?;
        let Self::Php {
            php,
            binding: Some(binding),
            ..
        } = self
        else {
            return Ok(server);
        };
        let package = binding.idle_package(state, php)?;
        crate::catalog::workbench::guard_extension_set(
            state,
            &package,
            binding.source_id,
            binding.target_id,
            &binding.reviewed_missing,
        )
        .await
        .map(Some)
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
                binding,
            } => {
                if let Some(binding) = binding {
                    ensure!(
                        site.spec["php"].as_str() == Some(binding.source.as_str()),
                        "website runtime changed; refresh the selection"
                    );
                    // The batch already holds the app lock. A new job queued
                    // behind it cannot change the runtime between websites.
                    state.db.with_conn(|c| binding.verify_identity(c, php))?;
                }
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
                site.spec["force_https"] = json!(enabled);
            }
            Self::Certificate {
                certificate_id,
                fingerprint,
                force_https,
            } => {
                site.spec["certificate_id"] = json!(certificate_id);
                site.spec["force_https"] = json!(force_https);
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
