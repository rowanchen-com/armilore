//! The preview and the writer use the same domain and document root ownership rules.
use super::{apply, document_root};
use crate::state::AppState;
use anyhow::{Result, ensure};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

#[derive(Default)]
pub(super) struct Owners {
    domains: HashMap<String, String>,
    roots: BTreeMap<PathBuf, String>,
}

impl Owners {
    /// Read once for a whole import. Do not hold SQLite while inspecting directories.
    pub(super) fn load(state: &AppState, except: Option<i64>) -> Result<Self> {
        state.db.with_conn(|c| {
            let mut owners = Self::default();
            let mut stmt = c.prepare(
                "SELECT primary_domain, site_type, json_extract(spec_json,'$.aliases'),
                        json_extract(spec_json,'$.root')
                 FROM websites WHERE id IS NOT ?1",
            )?;
            let mut rows = stmt.query([except])?;
            while let Some(row) = rows.next()? {
                let primary: String = row.get(0)?;
                owners.domains.insert(primary.clone(), primary.clone());
                if let Some(raw) = row.get::<_, Option<String>>(2)? {
                    for alias in serde_json::from_str::<Vec<String>>(&raw)? {
                        owners.domains.insert(alias, primary.clone());
                    }
                }
                if row.get::<_, String>(1)? != "proxy" {
                    let root: Option<String> = row.get(3)?;
                    let path = super::site_root(state, &primary, root.as_deref())?;
                    owners.roots.insert(path, primary);
                }
            }
            Ok(owners)
        })
    }

    pub(super) fn domain(&self, domain: &str) -> Option<&str> {
        self.domains.get(domain).map(String::as_str)
    }

    pub(super) fn directory(&self, path: &Path) -> Option<&str> {
        // Component comparisons keep /shop and /shop2 independent.
        if let Some(owner) = path.ancestors().find_map(|parent| self.roots.get(parent)) {
            return Some(owner);
        }
        self.roots
            .range(path.to_owned()..)
            .next()
            .filter(|(child, _)| child.starts_with(path))
            .map(|(_, owner)| owner.as_str())
    }
}

pub(super) fn check_site_conflicts(
    state: &AppState,
    previous: Option<&apply::Site>,
    domain: &str,
    aliases: &[String],
    spec: &Value,
    kind: &str,
) -> Result<()> {
    let except = previous.map(|site| site.id);
    let owners = Owners::load(state, except)?;
    for name in std::iter::once(domain).chain(aliases.iter().map(String::as_str)) {
        if let Some(owner) = owners.domain(name) {
            anyhow::bail!("domain {name} belongs to {owner}");
        }
    }
    if kind != "proxy" {
        let path = document_root(state, domain, spec)?;
        if let Some(owner) = owners.directory(&path) {
            anyhow::bail!("target directory belongs to {owner}");
        }
    }
    if kind == "php"
        && let Some(pool) = spec["fastcgi_pool"].as_str().filter(|p| !p.is_empty())
    {
        let binding = spec["php"].as_str().unwrap_or_default();
        ensure!(!binding.is_empty(), "choose a PHP runtime");
        crate::catalog::fastcgi::check_pool_owner(state, binding, pool, except)?;
    }
    Ok(())
}
