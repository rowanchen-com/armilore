//! The preview and the writer use the same domain and document root ownership rules.
use super::{apply, site_root};
use crate::state::AppState;
use anyhow::{Result, ensure};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

#[derive(Default)]
pub(super) struct Owners {
    pub(super) sites_dir: PathBuf,
    domains: HashMap<String, String>,
    roots: BTreeMap<PathBuf, String>,
    relations: HashMap<PathBuf, (i64, Option<i64>)>,
}

impl Owners {
    /// Read once for a whole import. Do not hold SQLite while inspecting directories.
    pub(super) fn load(state: &AppState, except: Option<i64>) -> Result<Self> {
        let dir = crate::catalog::web::shared_site_dir(state)?;
        state.db.with_conn(|c| {
            let mut owners = Self { sites_dir: dir, ..Self::default() };
            let mut stmt = c.prepare(
                "SELECT primary_domain, site_type, json_extract(spec_json,'$.aliases'),
                        json_extract(spec_json,'$.root'), id, json_extract(spec_json,'$.subsite_parent_id')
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
                let root: Option<String> = row.get(3)?;
                if crate::sites::nginx::uses_directory(&row.get::<_, String>(1)?, root.as_deref()) {
                    let path = site_root(&owners.sites_dir, &primary, root.as_deref())?;
                    owners.relations.insert(path.clone(), (row.get(4)?,row.get(5)?));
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

pub(super) fn ensure_no_children(state: &AppState, id: i64) -> Result<()> {
    let child: bool = state.db.with_conn(|c| Ok(c.query_row(
        "SELECT EXISTS(SELECT 1 FROM websites WHERE json_extract(spec_json,'$.subsite_parent_id')=?1)",
        [id], |row| row.get(0))?))?;
    ensure!(!child, "move or remove the subsites first");
    Ok(())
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
    let target = crate::sites::nginx::uses_directory(kind, spec["root"].as_str())
        .then(|| site_root(&owners.sites_dir, domain, spec["root"].as_str()))
        .transpose()?;
    let parent = spec["subsite_parent_id"].as_i64();
    for (root, (id, owner_parent)) in &owners.relations {
        if except.is_some() && *owner_parent == except {
            ensure!(
                target.as_deref() == root.parent() && parent.is_none(),
                "move the subsites before changing their parent directory"
            );
            continue;
        }
        let Some(path) = &target else {
            continue;
        };
        if parent == Some(*id) && path.parent() == Some(root.as_path()) {
            continue;
        }
        if path.starts_with(root) || root.starts_with(path) {
            anyhow::bail!("target directory belongs to {}", owners.roots[root]);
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
