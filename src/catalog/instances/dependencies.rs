//! One dependency check for the removal dialog and the queued task.
use crate::catalog::{CatalogService, InstalledAppConfig, valid_app_id};
use anyhow::{Context, Result, ensure};
use rusqlite::params;
use std::collections::{HashMap, hash_map::Entry};

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Reference {
    Website {
        name: String,
    },
    Schedule {
        name: String,
        id: i64,
        revision: i64,
    },
    App {
        name: String,
    },
}

impl Reference {
    fn name(&self) -> &str {
        match self {
            Self::Website { name } | Self::Schedule { name, .. } | Self::App { name } => name,
        }
    }
}

impl CatalogService {
    pub(crate) fn check_instance_removal(&self, cfg: &InstalledAppConfig) -> Result<()> {
        let refs = self.instance_references(cfg)?;
        ensure!(
            refs.is_empty(),
            "instance is in use by {}",
            refs.iter()
                .map(Reference::name)
                .collect::<Vec<_>>()
                .join(", ")
        );
        Ok(())
    }

    pub(crate) fn instance_references(&self, cfg: &InstalledAppConfig) -> Result<Vec<Reference>> {
        let mut refs: Vec<_> = crate::sites::dependent_domains(&self.db, cfg)?
            .into_iter()
            .map(|name| Reference::Website { name })
            .collect();
        let instances = self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT name,id,revision FROM schedules
                 WHERE enabled=1 AND action='object_backup' AND (
                    (backup_scope='app' AND target=?3 AND
                       install_id=?1)
                    OR (backup_scope='databases' AND target='instance'
                       AND json_extract(native_database,'$.source.instance')=?1
                       AND json_extract(native_database,'$.source.installed_at')=?2)
                 ) ORDER BY name,id",
            )?;
            let schedules = stmt.query_map(
                params![cfg.install_id, cfg.installed_at, cfg.instance_name],
                |row| {
                    Ok(Reference::Schedule {
                        name: row.get(0)?,
                        id: row.get(1)?,
                        revision: row.get(2)?,
                    })
                },
            )?;
            for schedule in schedules {
                refs.push(schedule?);
            }
            let mut stmt = c.prepare(
                "SELECT i.id,i.package,i.name,i.deployment,COALESCE(i.management_digest,i.bundle_digest)
                 FROM app_installs i
                 WHERE i.id<>?1 ORDER BY i.package,i.id",
            )?;
            let rows = stmt.query_map([cfg.install_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })?;

        // Read each distinct installed recipe once, outside the database lock.
        let mut manifests = HashMap::new();
        for (id, package, name, deployment, digest) in instances {
            ensure!(
                valid_app_id(&package) && package != "shared",
                "invalid package for {name} (#{id})"
            );
            let manifest = match manifests.entry((package.clone(), digest)) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let dir = self
                        .verified_dir(&package, &entry.key().1)
                        .with_context(|| format!("cannot verify recipe for {name} (#{id})"))?;
                    let manifest = Self::checked_manifest(&package, &dir)
                        .with_context(|| format!("cannot read dependencies for {name} (#{id})"))?;
                    entry.insert(manifest)
                }
            };
            ensure!(
                manifest.raw.deployment == deployment,
                "unknown deployment for {name} (#{id})"
            );
            if manifest.raw.requires.contains(&cfg.id) {
                let display = &manifest.raw.name;
                refs.push(Reference::App {
                    name: if name == package {
                        display.clone()
                    } else {
                        format!("{display} ({name})")
                    },
                });
            }
        }
        Ok(refs)
    }
}
