//! Read-only batch review. Row numbers refer to the pasted text, including blank lines.
use super::super::ownership::Owners;
use crate::{
    catalog::fastcgi,
    http::{
        error::{ApiError, ApiResult, ok_json},
        extract::AdminUser,
    },
    sites::{apply::Site, engine::Binding, nginx},
    state::AppState,
};
use anyhow::{Result, ensure};
use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct NewSite {
    pub(super) line: usize,
    pub(super) domain: String,
    aliases: Vec<String>,
    destination: String,
    remark: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Review {
    kind: String,
    entries: Vec<NewSite>,
}

#[derive(Serialize)]
pub(super) struct Issue {
    line: usize,
    reason: &'static str,
    detail: String,
}

impl Issue {
    pub(super) fn message(&self) -> String {
        format!("line {}: {} {}", self.line, self.reason, self.detail)
            .trim_end()
            .to_owned()
    }
}

pub(crate) async fn review(
    State(state): State<AppState>,
    _: AdminUser,
    Json(request): Json<Review>,
) -> ApiResult {
    let (_, issues) = check(&state, &request.kind, request.entries)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    ok_json(issues)
}

fn valid_folder(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with(['.', '-'])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

pub(super) fn check_import_directory(root: &std::path::Path) -> Result<()> {
    ensure!(
        !root.is_symlink() && (!root.try_exists()? || root.read_dir()?.next().is_none()),
        "directory already contains files; review it individually"
    );
    Ok(())
}

pub(super) async fn check(
    state: &AppState,
    kind: &str,
    mut entries: Vec<NewSite>,
) -> Result<(Vec<NewSite>, Vec<Issue>)> {
    ensure!(
        (1..=100).contains(&entries.len()),
        "provide 1 to 100 new sites"
    );
    ensure!(
        matches!(kind, "static" | "php" | "proxy"),
        "invalid site type"
    );
    let proxy = kind == "proxy";
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let existing = Owners::load(&state, None)?;
        let mut names = HashMap::new();
        let mut folders = HashMap::new();
        let mut issues = Vec::new();
        let mut last = 0;
        for entry in &mut entries {
            ensure!(entry.line > last, "invalid or duplicate import line");
            last = entry.line;
            if let Err(issue) = entry.validate(&existing, &names, &folders, proxy) {
                issues.push(issue);
                continue;
            }
            // Excluded rows must not claim a name or directory from a later valid row.
            for domain in std::iter::once(&entry.domain).chain(&entry.aliases) {
                names.insert(domain.clone(), entry.line);
            }
            if !proxy {
                folders.insert(entry.folder().to_owned(), entry.line);
            }
        }
        Ok((entries, issues))
    })
    .await?
}

impl NewSite {
    fn folder(&self) -> &str {
        if self.destination.is_empty() {
            &self.domain
        } else {
            &self.destination
        }
    }

    fn validate(
        &mut self,
        owners: &Owners,
        names: &HashMap<String, usize>,
        folders: &HashMap<String, usize>,
        proxy: bool,
    ) -> Result<(), Issue> {
        let line = self.line;
        let issue = |reason, detail: &str| Issue {
            line,
            reason,
            detail: detail.to_owned(),
        };
        self.name = self.name.trim().to_owned();
        if self.aliases.len() > 64
            || self.name.chars().count() > 100
            || self.remark.chars().count() > 2000
        {
            return Err(issue("columns", ""));
        }
        let mut seen = HashSet::new();
        for host in std::iter::once(&mut self.domain).chain(&mut self.aliases) {
            *host = nginx::normalize_site_domain(host).map_err(|_| issue("domain", ""))?;
            if !seen.insert(host.clone()) {
                return Err(issue("duplicate", host));
            }
            if let Some(owner) = owners.domain(host) {
                return Err(issue("in_use", &format!("{host} → {owner}")));
            }
            if let Some(previous) = names.get(host) {
                return Err(issue("duplicate", &format!("{host} · #{previous}")));
            }
        }
        if self.name.is_empty() && self.domain.len() > 100 {
            return Err(issue("columns", ""));
        }
        if proxy {
            self.destination =
                nginx::normalize_upstream(&self.destination).map_err(|_| issue("proxy", ""))?;
            return Ok(());
        }
        if self.destination.is_empty() {
            self.destination = nginx::site_folder(&self.domain);
        }
        let folder = self.folder();
        if !valid_folder(folder) {
            return Err(issue("folder", ""));
        }
        if let Some(previous) = folders.get(folder) {
            return Err(issue("duplicate", &format!("{folder} · #{previous}")));
        }
        let root = owners.sites_dir.join(folder);
        if let Some(owner) = owners.directory(&root) {
            return Err(issue("in_use", &format!("{folder} → {owner}")));
        }
        check_import_directory(&root).map_err(|_| issue("directory", folder))
    }

    pub(super) async fn reserve(
        &self,
        state: &AppState,
        kind: &str,
        php: Option<&str>,
        fastcgi_pool: Option<&str>,
        engine: &Binding,
        group_id: Option<i64>,
    ) -> Result<Site> {
        use super::super::{check_site_conflicts, provision};
        let mut spec = json!({"provider_install_id":engine.install_id,"aliases":self.aliases,"rewrite":"none"});
        if kind == "proxy" {
            spec["proxy_pass"] = json!(self.destination);
        } else {
            let root =
                crate::sites::engine::managed_paths(state, &engine.package, engine.install_id)?
                    .site_dir
                    .join(self.folder());
            check_import_directory(&root)?;
            spec["root"] = json!(root);
        }
        if let Some(runtime) = php {
            fastcgi::check_assignment_for(state, runtime, fastcgi_pool).await?;
            spec["php"] = json!(runtime);
            if let Some(pool) = fastcgi_pool.filter(|value| !value.is_empty()) {
                ensure!(fastcgi::valid_pool_name(pool), "invalid FastCGI pool name");
                spec["fastcgi_pool"] = json!(pool);
            }
        }
        let options = nginx::SiteOptions::for_save(&mut spec, &self.domain, kind)?;
        check_site_conflicts(state, None, &self.domain, &options.aliases, &spec, kind)?;
        let mut site = Site {
            id: 0,
            group_id,
            revision: 0,
            custom_config: String::new(),
            name: if self.name.is_empty() {
                self.domain.clone()
            } else {
                self.name.clone()
            },
            primary_domain: self.domain.clone(),
            provider: engine.package.clone(),
            site_type: kind.to_owned(),
            enabled: false,
            remark: self.remark.clone(),
            spec,
        };
        site.id = provision::reserve(state, &site, false)?;
        Ok(site)
    }
}
