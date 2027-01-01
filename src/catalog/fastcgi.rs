//! Bind sites to installed Compose instances. Upgrades keep the same socket
//! and binding, while a reinstall gets a new installation ID.
use super::deployment::container;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use futures_util::{StreamExt, stream};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

const SOCKET_TEMPLATE: &str =
    "${ARMILORE_ROOT}/docker/run/php/${ARMILORE_INSTANCE_NAME}/php-fpm.sock";

pub(super) fn valid_socket(path: &str) -> bool {
    path == SOCKET_TEMPLATE
}

pub(crate) fn valid_pool_name(name: &str) -> bool {
    name.len() <= 31
        && name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && name
            .bytes()
            .skip(1)
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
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
    owner: Owner,
}

#[derive(Serialize, Clone)]
pub(crate) struct Pool {
    pub name: String,
    pub owner_id: Option<i64>,
    pub ready: bool,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Owner {
    instance: String,
    container_name: String,
}

impl Owner {
    async fn check(&self) -> Result<()> {
        ensure!(
            container::inspect(&self.container_name, &self.instance)
                .await?
                .is_some_and(|live| live.status == "running"),
            "FastCGI container {} is not running",
            self.container_name
        );
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Endpoint {
    owner: Owner,
    pub path: PathBuf,
}

impl Endpoint {
    pub async fn check(&self) -> Result<()> {
        self.owner.check().await?;
        check_listener(&self.path).await
    }
}

impl Runtime {
    fn socket(&self, root: &Path, pool: Option<&str>) -> Result<Endpoint> {
        let dir = root.join("docker/run/php").join(&self.owner.instance);
        let path = if let Some(pool) = pool.filter(|p| !p.is_empty()) {
            ensure!(valid_pool_name(pool), "invalid FastCGI pool name");
            dir.join(format!("pool-{pool}.sock"))
        } else {
            dir.join("php-fpm.sock")
        };
        Ok(Endpoint {
            owner: self.owner.clone(),
            path,
        })
    }
}

#[derive(Default)]
pub(crate) struct Registry(HashMap<String, Runtime>);

impl Registry {
    pub fn load(c: &Connection) -> rusqlite::Result<Self> {
        // Only manifests declaring runtime.fastcgi can persist this template.
        // Query the installed contract even when the store is unavailable.
        let mut stmt = c.prepare(
            "SELECT id, package, version, fastcgi_binding, name, app_name, advanced_json
             FROM app_installs WHERE deployment='container' AND fastcgi_socket=?1
               AND fastcgi_binding IS NOT NULL",
        )?;
        let mut rows = stmt.query([SOCKET_TEMPLATE])?;
        let mut items = HashMap::new();
        while let Some(row) = rows.next()? {
            let instance: String = row.get(4)?;
            let Ok(advanced) = serde_json::from_str(&row.get::<_, String>(6)?) else {
                continue;
            };
            let container_name = container::name(&instance, &advanced);
            if !crate::docker::project_name(&instance)
                || !crate::docker::valid_name(&container_name)
            {
                continue;
            }
            let package: String = row.get(1)?;
            let mut name: String = row.get(5)?;
            if instance != package {
                name.push_str(&format!(" ({instance})"));
            }
            let item = Runtime {
                install_id: row.get(0)?,
                package,
                version: row.get(2)?,
                binding: row.get(3)?,
                owner: Owner {
                    instance,
                    container_name,
                },
                name,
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

    pub fn endpoint(&self, root: &Path, binding: &str, pool: Option<&str>) -> Result<Endpoint> {
        self.get(binding)
            .context("FastCGI installation changed or missing, select the runtime again")?
            .socket(root, pool)
    }
}

/// Inspect each instance once outside SQLite. Its pools can fail independently.
pub(crate) async fn listening(endpoints: Vec<Endpoint>) -> HashSet<PathBuf> {
    let mut groups = HashMap::<Owner, HashSet<PathBuf>>::new();
    for endpoint in endpoints {
        groups
            .entry(endpoint.owner)
            .or_default()
            .insert(endpoint.path);
    }
    stream::iter(groups)
        .map(|(owner, paths)| async move { owner.check().await.ok().map(|()| paths) })
        .buffer_unordered(8)
        .filter_map(std::future::ready)
        .flat_map(stream::iter)
        .map(|path| async move { check_listener(&path).await.ok().map(|()| path) })
        .buffer_unordered(8)
        .filter_map(std::future::ready)
        .collect()
        .await
}

pub(crate) fn socket_for(state: &AppState, binding: &str, pool: Option<&str>) -> Result<Endpoint> {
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
pub(crate) async fn check_assignment_for(
    state: &AppState,
    binding: &str,
    pool: Option<&str>,
) -> Result<()> {
    socket_for(state, binding, pool)?.check().await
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
    let mut sockets = Vec::new();
    for item in &mut items {
        let config = state
            .layout
            .docker_dir
            .join("apps")
            .join(&item.owner.instance)
            .join("conf/php-fpm.d");
        item.pools = list_pools(&config, owners.get(&item.binding)).await;
        for pool in &item.pools {
            sockets.push(item.socket(&state.layout.root, Some(&pool.name))?);
        }
        sockets.push(item.socket(&state.layout.root, None)?);
    }
    let ready = listening(sockets).await;
    for item in &mut items {
        let default = item.socket(&state.layout.root, None)?.path;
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

async fn list_pools(config_dir: &Path, owners: Option<&HashMap<String, i64>>) -> Vec<Pool> {
    let mut names = Vec::new();
    if config_dir.is_symlink() {
        return names;
    }
    let Ok(mut entries) = tokio::fs::read_dir(config_dir).await else {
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
async fn check_listener(path: &Path) -> Result<()> {
    use std::os::unix::fs::FileTypeExt;
    ensure!(
        path.parent().is_some_and(|dir| !dir.is_symlink())
            && tokio::fs::symlink_metadata(path)
                .await
                .is_ok_and(|m| m.file_type().is_socket()),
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
