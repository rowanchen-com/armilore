//! Installed instances are independent of store availability.
use super::{
    ActionSpec, CachedManifest, CatalogService, ContainerAdvancedConfig, InstalledAppConfig,
    InstalledAppInstance, MountSpec, StoredAppState, probe, resolve_install_dir,
};
use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use std::collections::{BTreeMap, HashMap};

impl ActionSpec {
    pub(crate) fn needs_installed_version(&self, container: bool) -> bool {
        self.resource == "version"
            || (self.id != "upgrade" && self.fields.iter().any(|f| f.key == "version"))
            || (container && matches!(self.id.as_str(), "upgrade" | "rebuild" | "rollback"))
    }
}

impl CatalogService {
    /// Never silently operate on an arbitrary instance of a multi-instance package.
    pub fn instance_id(&self, id: &str, target: Option<&str>) -> Result<Option<i64>> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id FROM app_installs WHERE package=?1 AND (?2 IS NULL OR name=?2) LIMIT 2",
            )?;
            let mut rows = stmt.query(params![id, target])?;
            let chosen = rows.next()?.map(|r| r.get::<_, i64>(0)).transpose()?;
            anyhow::ensure!(
                rows.next()?.is_none(),
                "multiple instances of {id}; select an installed instance explicitly"
            );
            Ok(chosen)
        })
    }

    /// Keep installed instances visible from SQLite even if the live store is unavailable.
    pub fn list_installed_instances(&self) -> Result<Vec<InstalledAppInstance>> {
        let manifests = self.manifests_for_installs();
        let manifest_map: HashMap<&str, &CachedManifest> =
            manifests.iter().map(|m| (m.raw.id.as_str(), m)).collect();
        let running_tasks=self.db.with_conn(|c|{
            let mut stmt=c.prepare("SELECT package,target,MAX(id) FROM tasks WHERE status='running' AND package<>'' GROUP BY package,target")?;
            let rows=stmt.query_map([],|r|Ok(((r.get::<_,String>(0)?,r.get::<_,String>(1)?),r.get::<_,i64>(2)?)))?;
            Ok(rows.collect::<rusqlite::Result<HashMap<_,_>>>()?)
        })?;
        let root_str = self.root_dir.to_string_lossy().replace('\\', "/");

        type InstRow = (
            i64,
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            bool,
            i64,
            i64,
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            i64,
        );

        let rows: Vec<InstRow> = self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id, package, name, deployment, version, params_json, web_ui,
                        service_status, home, sort_order, installed_at,
                        app_name, app_group, app_kind, description_json, actions_json, mounts_json, install_dir,last_probed_at
                 FROM app_installs
                 ORDER BY CASE WHEN sort_order > 0 THEN 0 ELSE 1 END, sort_order ASC, id ASC",
            )?;
            let mapped = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, i64>(8)? != 0,
                    r.get::<_, i64>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, String>(14)?,
                    r.get::<_, String>(15)?,
                    r.get::<_, String>(16)?,
                    r.get::<_, String>(17)?,
                    r.get::<_,i64>(18)?,
                ))
            })?;
            Ok(mapped.collect::<rusqlite::Result<Vec<_>>>()?)
        })?;

        type SnapshotBackfill = (i64, String, String, String, String, String, String, String);
        let adoptions = self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id,service_unit FROM app_installs WHERE adopted=1 AND deployment='system'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<HashMap<_, _>>>()?)
        })?;
        let mut list = Vec::with_capacity(rows.len());
        let mut archives: HashMap<String, Option<CachedManifest>> = HashMap::new();
        let mut backfills: Vec<SnapshotBackfill> = Vec::new();

        for (
            install_id,
            pkg_id,
            name,
            dep,
            ver,
            params_json,
            web_ui,
            status,
            home,
            sort_order,
            installed_at,
            snap_app_name,
            snap_group,
            snap_kind,
            snap_desc_json,
            snap_actions_json,
            snap_mounts_json,
            snap_install_dir,
            last_probed_at,
        ) in rows
        {
            let saved_params: BTreeMap<String, String> =
                serde_json::from_str(&params_json).unwrap_or_default();
            let build_method = saved_params
                .get("build")
                .filter(|v| matches!(v.as_str(), "source" | "prebuilt"))
                .cloned();
            let build_profile = saved_params
                .get("profile")
                .filter(|v| matches!(v.as_str(), "standard" | "extended"))
                .cloned();
            let port = saved_params.get("port").cloned().unwrap_or_default();
            let running_task_id = running_tasks.get(&(pkg_id.clone(), name.clone())).copied();
            let service_status = probe::visible_status(&status, last_probed_at);
            // Installed controls and mount paths follow the verified instance
            // bundle. The current catalog only supplies release information.
            let live = manifest_map.get(pkg_id.as_str()).copied();
            let hash = self
                .db
                .get_setting(&format!("instance_bundle:{install_id}"))?
                .or(self.db.get_setting(&format!("installed_bundle:{pkg_id}"))?);
            let archive = if let Some(digest) = hash.as_ref() {
                let cached = archives.entry(digest.clone()).or_insert_with(|| {
                    self.verified_dir(&pkg_id, digest)
                        .ok()
                        .and_then(|dir| Self::checked_manifest(&pkg_id, &dir).ok())
                });
                cached.as_ref().filter(|m| m.raw.id == pkg_id)
            } else {
                None
            };
            let installed = if hash.is_some() {
                archive
            } else {
                live.filter(|m| m.has_runner || snap_app_name.is_empty())
            };
            if let Some(entry) = installed {
                let raw = &entry.raw;
                let active_dep = if dep.is_empty() {
                    raw.deployment.clone()
                } else {
                    dep
                };
                let mut actions = raw.actions.clone();
                let mut mounts = raw.mounts.clone();
                let mut description = raw.description.clone();
                if active_dep != raw.deployment
                    && let Some(alt) = raw.alternatives.iter().find(|a| a.deployment == active_dep)
                {
                    if !alt.actions.is_empty() {
                        actions = alt.actions.clone();
                    }
                    if !alt.mounts.is_empty() {
                        mounts = alt.mounts.clone();
                    }
                    if !alt.description.is_empty() {
                        description = alt.description.clone();
                    }
                }
                let kind = if raw.kind.is_empty() {
                    "native".to_string()
                } else {
                    raw.kind.clone()
                };
                let group = if raw.group.is_empty() {
                    "system".to_string()
                } else {
                    raw.group.clone()
                };
                let releases = live.unwrap_or(entry);
                let lifecycle = &releases.raw.lifecycle;
                let scoped = active_dep == "standalone" && !lifecycle.upgrade_scope.is_empty();
                let mut versions = releases.versions.clone();
                if scoped {
                    versions.retain(|target| lifecycle.permits_upgrade(&ver, target));
                }
                let latest_version = versions.first().cloned().unwrap_or_else(|| {
                    if scoped {
                        ver.clone()
                    } else {
                        releases.raw.version.clone()
                    }
                });
                if let Some(current) = live
                    && archive.is_some()
                {
                    let current_actions = if active_dep == current.raw.deployment {
                        Some(&current.raw.actions)
                    } else {
                        current
                            .raw
                            .alternatives
                            .iter()
                            .find(|a| a.deployment == active_dep)
                            .map(|a| &a.actions)
                    };
                    actions.retain(|a| a.id != "upgrade");
                    if let Some(upgrade) =
                        current_actions.and_then(|items| items.iter().find(|a| a.id == "upgrade"))
                    {
                        actions.push(upgrade.clone());
                    }
                }
                if scoped {
                    if versions.is_empty() {
                        actions.retain(|a| a.id != "upgrade");
                    } else if let Some(upgrade) = actions.iter_mut().find(|a| a.id == "upgrade") {
                        for field in &mut upgrade.fields {
                            if field.choices.as_deref() == Some("catalog/versions") {
                                field.default = Some(latest_version.clone());
                            }
                        }
                    }
                }
                let install_dir = if kind == "container" || active_dep == "container" {
                    format!("{}/docker/apps/{}", root_str.trim_end_matches('/'), name)
                } else {
                    resolve_install_dir(&root_str, &raw.id, &kind, &active_dep, &mounts)
                };
                let deep_manage =
                    raw.workbench.is_some() || super::supports_deep_management(&raw.id);

                if snap_app_name.is_empty() || snap_install_dir.is_empty() {
                    backfills.push((
                        install_id,
                        raw.name.clone(),
                        group.clone(),
                        kind.clone(),
                        serde_json::to_string(&description).unwrap_or_else(|_| "{}".into()),
                        serde_json::to_string(&actions).unwrap_or_else(|_| "[]".into()),
                        serde_json::to_string(&mounts).unwrap_or_else(|_| "[]".into()),
                        install_dir.clone(),
                    ));
                }

                list.push(InstalledAppInstance {
                    build_method,
                    build_profile,
                    capabilities: raw.capabilities.clone(),
                    adopted: adoptions.contains_key(&install_id),
                    service_unit: adoptions.get(&install_id).cloned().unwrap_or_default(),
                    install_id,
                    package: raw.id.clone(),
                    name,
                    app_name: raw.name.clone(),
                    group,
                    kind,
                    deployment: active_dep,
                    version: ver,
                    latest_version,
                    versions,
                    description,
                    service_status,
                    port,
                    web_ui,
                    install_dir,
                    home,
                    sort_order,
                    installed_at,
                    running_task_id,
                    has_logo: entry.has_logo,
                    deep_manage,
                    catalog_missing: live.is_none_or(|m| !m.has_runner),
                    last_probed_at,
                    runner_available: entry.has_runner,
                    can_operate: false,
                    mounts,
                    actions,
                });
            } else {
                // Only expose script actions if the retained package passes integrity checks.
                let active_dep = if dep.is_empty() {
                    if snap_kind == "container" {
                        "container".to_string()
                    } else {
                        "native".to_string()
                    }
                } else {
                    dep
                };
                let kind = if !snap_kind.is_empty() {
                    snap_kind
                } else if active_dep == "container" {
                    "container".to_string()
                } else {
                    "native".to_string()
                };
                let group = if snap_group.is_empty() {
                    "system".to_string()
                } else {
                    snap_group
                };
                let app_name = if snap_app_name.is_empty() {
                    pkg_id.clone()
                } else {
                    snap_app_name
                };
                let description: HashMap<String, String> =
                    serde_json::from_str(&snap_desc_json).unwrap_or_default();
                let actions: Vec<ActionSpec> =
                    serde_json::from_str(&snap_actions_json).unwrap_or_default();
                let mounts: Vec<MountSpec> =
                    serde_json::from_str(&snap_mounts_json).unwrap_or_default();
                let install_dir = if !snap_install_dir.is_empty() {
                    snap_install_dir
                } else if kind == "container" || active_dep == "container" {
                    format!("{}/docker/apps/{}", root_str.trim_end_matches('/'), name)
                } else {
                    format!("{}/server/{}", root_str.trim_end_matches('/'), pkg_id)
                };
                let versions = if ver.is_empty() {
                    Vec::new()
                } else {
                    vec![ver.clone()]
                };
                let actions = if let Some(snapshot) = archive {
                    let spec = &snapshot.raw;
                    if active_dep == spec.deployment {
                        spec.actions.clone()
                    } else {
                        spec.alternatives
                            .iter()
                            .find(|v| v.deployment == active_dep)
                            .map(|a| a.actions.clone())
                            .unwrap_or(actions)
                    }
                } else {
                    Vec::new()
                };
                let deep_manage = archive.as_ref().is_some_and(|m| m.raw.workbench.is_some())
                    || super::supports_deep_management(&pkg_id);

                list.push(InstalledAppInstance {
                    build_method,
                    build_profile,
                    capabilities: archive
                        .map(|m| m.raw.capabilities.clone())
                        .unwrap_or_default(),
                    adopted: adoptions.contains_key(&install_id),
                    service_unit: adoptions.get(&install_id).cloned().unwrap_or_default(),
                    install_id,
                    package: pkg_id,
                    name,
                    app_name,
                    group,
                    kind,
                    deployment: active_dep,
                    version: ver.clone(),
                    latest_version: ver,
                    versions,
                    description,
                    service_status,
                    port,
                    web_ui,
                    install_dir,
                    home,
                    sort_order,
                    installed_at,
                    running_task_id,
                    has_logo: archive.as_ref().is_some_and(|m| m.has_logo),
                    deep_manage,
                    catalog_missing: true,
                    last_probed_at,
                    runner_available: archive.is_some(),
                    can_operate: false,
                    mounts,
                    actions,
                });
            }
        }

        // Lazily populate offline snapshot columns for any legacy rows migrated from < v7.
        if !backfills.is_empty() {
            let _ = self.db.with_conn(|c| {
                let tx = c.unchecked_transaction()?;
                for (id, app_name, grp, knd, desc_j, act_j, mnt_j, idir) in &backfills {
                    tx.execute(
                        "UPDATE app_installs
                         SET app_name = ?2, app_group = ?3, app_kind = ?4,
                             description_json = ?5, actions_json = ?6, mounts_json = ?7, install_dir = ?8
                         WHERE id = ?1",
                        params![id, app_name, grp, knd, desc_j, act_j, mnt_j, idir],
                    )?;
                }
                tx.commit()?;
                Ok(())
            });
        }

        for item in &mut list {
            if item.adopted {
                item.runner_available = crate::adopt::valid_unit(&item.service_unit);
                item.actions = ["start", "stop", "restart", "reload"]
                    .into_iter()
                    .map(|name| ActionSpec {
                        id: name.to_owned(),
                        destructive: matches!(name, "stop" | "restart"),
                        label: HashMap::new(),
                        resource: String::new(),
                        fields: Vec::new(),
                    })
                    .collect();
                // Do not expose an unrelated catalog workbench for an external service.
                item.deep_manage = false;
                item.mounts.clear();
                item.install_dir.clear();
                continue;
            }
            if item.version.is_empty() {
                let container = item.kind == "container" || item.deployment == "container";
                item.actions
                    .retain(|action| !action.needs_installed_version(container));
                if item.package == "php" {
                    item.deep_manage = false;
                }
            }
        }
        Ok(list)
    }

    pub fn load_installed_config(&self, install_id: i64) -> Result<Option<InstalledAppConfig>> {
        let row = self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id, package, name, deployment, version, params_json, advanced_json,
                        compose_yaml, web_ui, service_status, installed_at,
                        app_name, app_kind, install_dir,last_probed_at
                 FROM app_installs WHERE id = ?1",
            )?;
            let mut rows = stmt.query([install_id])?;
            if let Some(r) = rows.next()? {
                Ok(Some((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, i64>(14)?,
                )))
            } else {
                Ok(None)
            }
        })?;
        let Some((
            id,
            pkg_id,
            instance_name,
            deployment,
            version,
            params_json,
            advanced_json,
            compose_yaml,
            web_ui,
            service_status,
            installed_at,
            snap_name,
            snap_kind,
            snap_install_dir,
            last_probed_at,
        )) = row
        else {
            return Ok(None);
        };

        let manifests = self.manifests_for_installs();
        let pinned = self.instance_dir(&pkg_id, id).and_then(|dir| {
            dir.map(|dir| Self::checked_manifest(&pkg_id, &dir))
                .transpose()
        });
        let cached = match &pinned {
            Ok(Some(entry)) => Some(entry),
            Ok(None) => manifests.iter().find(|m| m.raw.id == pkg_id),
            Err(_) => None,
        };

        let params: BTreeMap<String, String> =
            serde_json::from_str(&params_json).unwrap_or_default();
        let advanced: ContainerAdvancedConfig =
            serde_json::from_str(&advanced_json).unwrap_or_default();

        let (app_name, kind, default_dep, mounts) = if let Some(entry) = cached {
            let k = if entry.raw.kind.is_empty() {
                "native".to_string()
            } else {
                entry.raw.kind.clone()
            };
            (
                entry.raw.name.clone(),
                k,
                entry.raw.deployment.clone(),
                entry
                    .raw
                    .alternatives
                    .iter()
                    .find(|alt| alt.deployment == deployment)
                    .filter(|alt| !alt.mounts.is_empty())
                    .map(|alt| alt.mounts.clone())
                    .unwrap_or_else(|| entry.raw.mounts.clone()),
            )
        } else {
            let k = if !snap_kind.is_empty() {
                snap_kind
            } else if deployment == "container" {
                "container".to_string()
            } else {
                "native".to_string()
            };
            let nm = if snap_name.is_empty() {
                pkg_id.clone()
            } else {
                snap_name
            };
            (nm, k, deployment.clone(), Vec::new())
        };

        let eff_dep = if deployment.is_empty() {
            default_dep
        } else {
            deployment
        };
        let raw_compose = if (kind == "container" || eff_dep == "container")
            && super::valid_version_segment(&version)
        {
            // Never replace the exact installed template with the current first store release.
            self.management_dir(&pkg_id, id)
                .ok()
                .and_then(|dir| {
                    std::fs::read_to_string(
                        dir.join("versions")
                            .join(&version)
                            .join("docker-compose.yml"),
                    )
                    .ok()
                })
                .unwrap_or_default()
        } else {
            String::new()
        };
        let docker_compose = if !compose_yaml.trim().is_empty() {
            compose_yaml
        } else {
            raw_compose.clone()
        };
        let root_str = self.root_dir.to_string_lossy().replace('\\', "/");
        let install_dir = if !snap_install_dir.is_empty() {
            snap_install_dir
        } else if kind == "container" || eff_dep == "container" {
            format!(
                "{}/docker/apps/{}",
                root_str.trim_end_matches('/'),
                instance_name
            )
        } else {
            resolve_install_dir(&root_str, &pkg_id, &kind, &eff_dep, &mounts)
        };

        Ok(Some(InstalledAppConfig {
            install_id: id,
            id: pkg_id,
            name: app_name,
            instance_name,
            kind,
            deployment: eff_dep,
            version,
            service_status: probe::visible_status(&service_status, last_probed_at),
            installed_at,
            install_dir,
            web_ui,
            params,
            advanced,
            docker_compose,
            raw_compose,
        }))
    }

    pub fn install_name_exists(&self, name: &str) -> Result<bool> {
        self.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE name = ?1)",
                [name],
                |r| r.get(0),
            )?)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn upsert_installed_instance(
        &self,
        package: &str,
        instance_name: &str,
        deployment: &str,
        version: &str,
        params: &BTreeMap<String, String>,
        advanced: &ContainerAdvancedConfig,
        compose_yaml: &str,
        home: bool,
        observation: Option<&super::deployment::Observation<'_>>,
    ) -> Result<(i64, bool)> {
        let now = jiff::Timestamp::now().as_second();
        let params_json = serde_json::to_string(params)?;
        let advanced_json = serde_json::to_string(advanced)?;
        let inst_name = if instance_name.is_empty() {
            package
        } else {
            instance_name
        };

        // Snapshot catalog metadata onto the instance row so it survives offline / removed catalog.
        let root_str = self.root_dir.to_string_lossy().replace('\\', "/");
        let (snap_app_name, snap_group, snap_kind, snap_desc, snap_actions, snap_mounts, snap_dir) =
            if let Ok(manifests) = self.load_cached_manifests()
                && let Some(entry) = manifests.iter().find(|m| m.raw.id == package)
            {
                let raw = &entry.raw;
                let eff_dep = if deployment.is_empty() {
                    raw.deployment.as_str()
                } else {
                    deployment
                };
                let mut actions = raw.actions.clone();
                let mut mounts = raw.mounts.clone();
                let mut desc = raw.description.clone();
                if eff_dep != raw.deployment
                    && let Some(alt) = raw.alternatives.iter().find(|a| a.deployment == eff_dep)
                {
                    if !alt.actions.is_empty() {
                        actions = alt.actions.clone();
                    }
                    if !alt.mounts.is_empty() {
                        mounts = alt.mounts.clone();
                    }
                    if !alt.description.is_empty() {
                        desc = alt.description.clone();
                    }
                }
                let kind = if raw.kind.is_empty() {
                    "native".to_string()
                } else {
                    raw.kind.clone()
                };
                let grp = if raw.group.is_empty() {
                    "system".to_string()
                } else {
                    raw.group.clone()
                };
                let dir = if kind == "container" || eff_dep == "container" {
                    format!(
                        "{}/docker/apps/{}",
                        root_str.trim_end_matches('/'),
                        inst_name
                    )
                } else {
                    resolve_install_dir(&root_str, &raw.id, &kind, eff_dep, &mounts)
                };
                (
                    raw.name.clone(),
                    grp,
                    kind,
                    serde_json::to_string(&desc).unwrap_or_else(|_| "{}".into()),
                    serde_json::to_string(&actions).unwrap_or_else(|_| "[]".into()),
                    serde_json::to_string(&mounts).unwrap_or_else(|_| "[]".into()),
                    dir,
                )
            } else {
                let kind = if deployment == "container" {
                    "container".to_string()
                } else {
                    "native".to_string()
                };
                let dir = if kind == "container" {
                    format!(
                        "{}/docker/apps/{}",
                        root_str.trim_end_matches('/'),
                        inst_name
                    )
                } else {
                    format!("{}/server/{}", root_str.trim_end_matches('/'), package)
                };
                (
                    package.to_string(),
                    "system".to_string(),
                    kind,
                    "{}".to_string(),
                    "[]".to_string(),
                    "[]".to_string(),
                    dir,
                )
            };

        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let mut quick = Self::quick_ids(&tx)?;
            let other: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE name=?1 AND package<>?2)",
                params![inst_name, package],
                |r| r.get(0),
            )?;
            anyhow::ensure!(!other, "instance name already used by another package");
            tx.execute(
                "INSERT INTO app_installs (
                    package, name, deployment, version, params_json, advanced_json,
                    compose_yaml, web_ui, service_status, home, sort_order, installed_at, updated_at,
                    app_name, app_group, app_kind, description_json, actions_json, mounts_json, install_dir
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '', 'unknown', ?8, 0, ?9, ?9,
                         ?10, ?11, ?12, ?13, ?14, ?15, ?16)
                 ON CONFLICT(name) DO UPDATE SET
                    deployment = excluded.deployment,
                    version = excluded.version,
                    params_json = excluded.params_json,
                    advanced_json = excluded.advanced_json,
                    compose_yaml = excluded.compose_yaml,
                    service_status = 'unknown', last_probed_at = 0,
                    updated_at = excluded.updated_at,
                    app_name = excluded.app_name,
                    app_group = excluded.app_group,
                    app_kind = excluded.app_kind,
                    description_json = excluded.description_json,
                    actions_json = excluded.actions_json,
                    mounts_json = excluded.mounts_json,
                    install_dir = excluded.install_dir",
                params![
                    package,
                    inst_name,
                    deployment,
                    version,
                    params_json,
                    advanced_json,
                    compose_yaml,
                    0i64,
                    now,
                    snap_app_name,
                    snap_group,
                    snap_kind,
                    snap_desc,
                    snap_actions,
                    snap_mounts,
                    snap_dir
                ],
            )?;
            let id: i64 = tx.query_row(
                "SELECT id FROM app_installs WHERE name = ?1",
                [inst_name],
                |r| r.get(0),
            )?;
            if let Some(result)=observation{
                tx.execute("UPDATE app_installs SET service_status=?1,last_probed_at=?2 WHERE id=?3",params![result.state,now,id])?;
                if let Some(hash)=result.bundle{
                    for key in [format!("instance_bundle:{id}"),format!("installed_bundle:{package}")]{
                        tx.execute("INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3)
                             ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                             params![key,hash,now])?;
                    }
                }
            }
            // A full dashboard must not fail a successful installation or displace a user's pin.
            if home {
                if quick.len() < Self::MAX_DASHBOARD_QUICK_APPS && !quick.contains(&id) {
                    quick.push(id);
                }
                Self::write_quick_ids(&tx, &quick)?;
            }
            tx.commit()?;
            Ok((id, quick.contains(&id)))
        })
    }

    pub fn update_installed_instance_web_ui(&self, install_id: i64, web_ui: &str) -> Result<()> {
        let now = jiff::Timestamp::now().as_second();
        self.db.with_conn(|c| {
            c.execute(
                "UPDATE app_installs SET web_ui = ?2, updated_at = ?3 WHERE id = ?1",
                params![install_id, web_ui, now],
            )?;
            Ok(())
        })
    }

    /// Remove only metadata for an explicitly adopted service. This operation never
    /// executes the package uninstall hook and never touches the host service.
    pub fn detach_instance(&self, id: i64, name: &str) -> Result<()> {
        self.db.with_conn(|c|{
            let tx=c.unchecked_transaction()?;
            let changed=tx.execute(
                "DELETE FROM app_installs WHERE id=?1 AND name=?2 AND adopted=1 AND deployment='system'
                 AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.package=app_installs.package AND t.status='running')",
                params![id,name])?;
            anyhow::ensure!(changed==1,"instance changed, not adopted or a service task is still active");
            tx.execute("DELETE FROM settings WHERE key IN ('previous_config:'||?1,'instance_bundle:'||?1)",[id])?;
            let ids=Self::quick_ids(&tx)?;
            Self::write_quick_ids(&tx,&ids)?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn delete_installed_instance(&self, install_id: i64) -> Result<Option<String>> {
        self.db.with_conn(|c|{
            let tx=c.unchecked_transaction()?;
            let package:Option<String>=tx.query_row("SELECT package FROM app_installs WHERE id=?1 AND adopted=0",[install_id],|r|r.get(0)).optional()?;
            if let Some(ref pkg)=package{
                tx.execute("DELETE FROM settings WHERE key IN ('previous_config:'||?1,'instance_bundle:'||?1)",[install_id])?;
                tx.execute("DELETE FROM app_installs WHERE id=?1",[install_id])?;
                let ids=Self::quick_ids(&tx)?;
                Self::write_quick_ids(&tx,&ids)?;
                tx.execute("DELETE FROM settings WHERE key='installed_bundle:'||?1 AND NOT EXISTS (SELECT 1 FROM app_installs WHERE package=?1)",[pkg])?;
            }
            tx.commit()?;
            Ok(package)
        })
    }

    /// Package summaries are projections of installed instances. No separate package-level writes.
    pub(super) fn load_states(&self) -> Result<HashMap<String, StoredAppState>> {
        self.db.with_conn(|c|{
            let mut stmt=c.prepare("SELECT package,version,deployment,name,params_json,web_ui,service_status,installed_at,last_probed_at
                FROM app_installs ORDER BY package,id")?;
            let mut rows=stmt.query([])?;
            let mut map:HashMap<String,StoredAppState>=HashMap::new();
            while let Some(row)=rows.next()?{
                let package:String=row.get(0)?;
                let status=probe::visible_status(&row.get::<_,String>(6)?,row.get(8)?);
                let version:String=row.get(1)?;
                if let Some(entry)=map.get_mut(&package){
                    entry.count+=1;
                    if entry.service_status!=status{entry.service_status="mixed".into();}
                    if entry.actual!=version{entry.actual.clear();}
                    entry.instance_name.clear();
                    entry.params_json.clear();
                    entry.web_ui.clear();
                }else{
                    map.insert(package,StoredAppState{installed:true,count:1,actual:version,
                        instance_name:row.get(3)?,params_json:row.get(4)?,web_ui:row.get(5)?,service_status:status,installed_at:row.get(7)?});
                }
            }
            Ok(map)
        })
    }
}
