//! A binding points to an installed version, never a checkout or an unowned
//! directory. A reinstall gets a new identifier, even at the same version.
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use futures_util::{StreamExt, stream};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

pub(super) fn valid_socket(path: &str) -> bool {
    path.len() <= 96
        && path.ends_with(".sock")
        && path.split('/').all(|s| {
            !s.is_empty()
                && !s.starts_with('.')
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}

pub(crate) fn valid_pool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 31
        && name.bytes().enumerate().all(|(index, b)| {
            (index == 0 && b.is_ascii_lowercase()
                || index > 0
                    && (b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-'))
        })
        && !matches!(name, "www-data" | "nobody" | "root")
}

#[derive(Serialize)]
pub(crate) struct Runtime {
    pub binding: String,
    pub install_id: i64,
    pub package: String,
    pub name: String,
    pub version: String,
    pub ready: bool,
    pub pools: Vec<Pool>,
    #[serde(skip)]
    relative_socket: String,
}

#[derive(Serialize, Clone)]
pub(crate) struct Pool {
    pub name: String,
    pub owner_id: Option<i64>,
    pub ready: bool,
}

impl Runtime {
    fn socket(&self, root: &Path, pool: Option<&str>) -> Result<PathBuf> {
        ensure!(
            super::valid_app_id(&self.package)
                && super::valid_release_version(&self.version)
                && valid_socket(&self.relative_socket),
            "invalid FastCGI instance path"
        );
        let path = root
            .join("server")
            .join(&self.package)
            .join(&self.version)
            .join(&self.relative_socket);
        let Some(pool) = pool.filter(|p| !p.is_empty()) else {
            return Ok(path);
        };
        ensure!(valid_pool_name(pool), "invalid FastCGI pool name");
        Ok(path.with_file_name(format!("pool-{pool}.sock")))
    }
}

#[derive(Default)]
pub(crate) struct Registry(HashMap<String, Runtime>);

impl Registry {
    pub fn load(c: &Connection) -> rusqlite::Result<Self> {
        let mut stmt = c.prepare(
            "SELECT id, package, version, fastcgi_binding, fastcgi_socket, app_name
             FROM app_installs WHERE deployment='standalone' AND fastcgi_binding IS NOT NULL",
        )?;
        let mut rows = stmt.query([])?;
        let mut items = HashMap::new();
        while let Some(row) = rows.next()? {
            let item = Runtime {
                install_id: row.get(0)?,
                package: row.get(1)?,
                version: row.get(2)?,
                binding: row.get(3)?,
                relative_socket: row.get(4)?,
                name: row.get(5)?,
                ready: false,
                pools: Vec::new(),
            };
            items.insert(item.binding.clone(), item);
        }
        Ok(Self(items))
    }

    pub fn get(&self, binding: &str) -> Option<&Runtime> {
        self.0.get(binding)
    }

    pub fn endpoint(&self, root: &Path, binding: &str, pool: Option<&str>) -> Result<PathBuf> {
        self.get(binding)
            .context("FastCGI installation changed or missing, select the runtime again")?
            .socket(root, pool)
    }
}

/// Check each distinct socket outside SQLite. A named pool can be down even
/// when the default listener on the same PHP installation is healthy.
pub(crate) async fn listening(paths: HashSet<PathBuf>) -> HashSet<PathBuf> {
    stream::iter(paths)
        .map(|path| async move { check_listener(&path).await.ok().map(|()| path) })
        .buffer_unordered(8)
        .filter_map(std::future::ready)
        .collect()
        .await
}

pub(crate) fn socket_for(state: &AppState, binding: &str, pool: Option<&str>) -> Result<PathBuf> {
    state
        .db
        .with_conn(|c| Registry::load(c)?.endpoint(&state.layout.root, binding, pool))
}

pub(crate) fn check_pool_owner(
    state: &AppState,
    binding: &str,
    pool: &str,
    except: Option<i64>,
) -> Result<()> {
    if pool.is_empty() {
        return Ok(());
    }
    state.db.with_conn(|c| {
        use rusqlite::OptionalExtension;
        let owner: Option<String> = c.query_row(
            "SELECT primary_domain FROM websites
             WHERE site_type='php' AND json_extract(spec_json,'$.fastcgi_pool') <> ''
               AND json_extract(spec_json,'$.php')=?1 AND json_extract(spec_json,'$.fastcgi_pool')=?2
               AND id IS NOT ?3",
            rusqlite::params![binding, pool, except],
            |row| row.get(0),
        ).optional()?;
        if let Some(domain) = owner {
            anyhow::bail!("FastCGI pool {pool} belongs to {domain}");
        }
        Ok(())
    })
}

/// Check a new binding before reserving a draft or changing a paused site.
/// Active sites also recheck the listener immediately before publication.
pub(crate) async fn check_assignment(state: &AppState, binding: &str) -> Result<()> {
    check_assignment_for(state, binding, None).await
}

pub(crate) async fn check_assignment_for(
    state: &AppState,
    binding: &str,
    pool: Option<&str>,
) -> Result<()> {
    let path = socket_for(state, binding, pool)?;
    check_listener(&path).await?;
    Ok(())
}

/// A pool is a site-facing resource. Removing it while a saved site still
/// points at its socket would make the next reload fail, so the app action is
/// rejected while the site lock is held.
pub(crate) fn ensure_pool_unused(state: &AppState, install_id: i64, pool: &str) -> Result<()> {
    ensure!(valid_pool_name(pool), "invalid FastCGI pool name");
    state.db.with_conn(|c| {
        let binding: String = c.query_row(
            "SELECT fastcgi_binding FROM app_installs WHERE id=?1 AND fastcgi_binding IS NOT NULL",
            [install_id],
            |r| r.get(0),
        )?;
        let count: i64 = c.query_row(
            "SELECT COUNT(*) FROM websites
             WHERE site_type='php'
               AND json_extract(spec_json,'$.php')=?1
               AND COALESCE(json_extract(spec_json,'$.fastcgi_pool'),'')=?2",
            rusqlite::params![binding, pool],
            |r| r.get(0),
        )?;
        anyhow::ensure!(
            count == 0,
            "FastCGI pool {pool} is still used by {count} website(s)"
        );
        Ok(())
    })
}

pub(crate) async fn options(state: &AppState) -> Result<Vec<Runtime>> {
    let (registered, owners) = state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT json_extract(spec_json,'$.php'), json_extract(spec_json,'$.fastcgi_pool'), id
             FROM websites WHERE site_type='php' AND json_extract(spec_json,'$.fastcgi_pool') <> ''"
        )?;
        let mut owners = HashMap::<String, HashMap<String, i64>>::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            owners
                .entry(row.get(0)?)
                .or_default()
                .insert(row.get(1)?, row.get(2)?);
        }
        Ok((Registry::load(c)?, owners))
    })?;
    let mut items: Vec<_> = registered.0.into_values().collect();
    let mut sockets = HashSet::new();
    for item in &mut items {
        let default = item.socket(&state.layout.root, None)?;
        if let Some(parent) = default.parent() {
            item.pools = list_pools(parent, owners.get(&item.binding)).await;
            for pool in &item.pools {
                sockets.insert(item.socket(&state.layout.root, Some(&pool.name))?);
            }
        }
        sockets.insert(default);
    }
    let ready = listening(sockets).await;
    for item in &mut items {
        let default = item.socket(&state.layout.root, None)?;
        item.ready = ready.contains(&default);
        for pool in &mut item.pools {
            pool.ready =
                ready.contains(&default.with_file_name(format!("pool-{}.sock", pool.name)));
        }
    }
    items.sort_by(|a, b| {
        super::compare_version(&b.version, &a.version)
            .then_with(|| a.package.cmp(&b.package))
            .then_with(|| a.install_id.cmp(&b.install_id))
    });
    Ok(items)
}

fn socket_exists(path: &Path) -> bool {
    {
        use std::os::unix::fs::FileTypeExt;
        path.symlink_metadata()
            .is_ok_and(|m| m.file_type().is_socket())
    }
}

async fn list_pools(dir: &Path, owners: Option<&HashMap<String, i64>>) -> Vec<Pool> {
    let mut names = Vec::new();
    let Some(version_dir) = dir.parent() else {
        return names;
    };
    let config_dir = version_dir.join("etc/php-fpm.d");
    let Ok(mut entries) = tokio::fs::read_dir(&config_dir).await else {
        return names;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(pool) = name
            .strip_prefix("armilore-")
            .and_then(|v| v.strip_suffix(".conf"))
        else {
            continue;
        };
        if !valid_pool_name(pool)
            || !tokio::fs::symlink_metadata(entry.path())
                .await
                .is_ok_and(|m| m.is_file())
        {
            continue;
        }
        names.push(Pool {
            name: pool.to_owned(),
            owner_id: owners.and_then(|o| o.get(pool)).copied(),
            ready: false,
        });
    }
    names.sort_by(|a, b| a.name.cmp(&b.name));
    names
}

// A stale socket may outlive its FastCGI worker.
pub(crate) async fn check_listener(path: &Path) -> Result<()> {
    ensure!(
        socket_exists(path),
        "start FastCGI first: {}",
        path.display()
    );
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::net::UnixStream::connect(path),
    )
    .await
    .context("FastCGI connection timed out")?
    .context("FastCGI is not accepting connections")?;
    Ok(())
}

// Only existing system sites can retain their original runtime. It is never
// offered for new sites, clones or version changes.
