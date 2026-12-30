//! Management scripts can change without rebuilding the installed service.
//! Keep the original installation digest for backup identity and offline rollback.
use super::{
    CatalogService,
    changes::{FileChange, Files},
};
use crate::catalog::{
    CachedManifest, manifest, valid_app_id, valid_release_version, version_subdirectory, workbench,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Serialize)]
pub(crate) struct RecipeIdentity {
    pub package: String,
    pub name: String,
    pub version: String,
    pub original: String,
    pub current: String,
    #[serde(skip)]
    fastcgi_socket: String,
    #[serde(skip)]
    deployment: String,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum Update {
    Missing,
    Unreadable,
    Incompatible,
    Damaged,
    OriginalUnavailable,
    Repairable {
        changes: Vec<FileChange>,
    },
    Current,
    Original,
    Available {
        candidate: String,
        changes: Vec<FileChange>,
    },
}

#[derive(Serialize)]
pub(crate) struct RecipePlan {
    #[serde(flatten)]
    identity: RecipeIdentity,
    #[serde(flatten)]
    update: Update,
    rollback: Option<Vec<FileChange>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RecipeSelection {
    pub repair: bool,
    pub original: String,
    pub current: String,
    pub target: String,
    pub version: String,
}

impl CatalogService {
    pub(crate) fn recipe_identity(&self, id: i64) -> Result<RecipeIdentity> {
        self.db.with_conn(|c| {
            c.query_row(
                "SELECT i.package,i.name,i.version,i.bundle_digest,COALESCE(i.management_digest,i.bundle_digest),i.fastcgi_socket,i.deployment
                 FROM app_installs i
                 WHERE i.id=?1",
                [id],
                |row| {
                    Ok(RecipeIdentity {
                        package: row.get(0)?,
                        name: row.get(1)?,
                        version: row.get(2)?,
                        original: row.get(3)?,
                        current: row.get(4)?,
                        fastcgi_socket: row.get(5)?,
                        deployment: row.get(6)?,
                    })
                },
            )
            .optional()?
            .context("no retained installation recipe")
        })
    }

    pub(crate) fn recipe_plan(&self, id: i64) -> Result<RecipePlan> {
        let identity = self.recipe_identity(id)?;
        let package = &identity.package;
        let (original, base) = match Files::archive(self, package, &identity.original) {
            Ok(archive) => archive,
            Err(err) => {
                tracing::warn!("original recipe unavailable for instance {id}: {err:#}");
                let update = self.missing_recipe(&identity);
                return Ok(RecipePlan {
                    identity,
                    update,
                    rollback: None,
                });
            }
        };

        // Compose and lifecycle scripts must stay pinned to the same release.
        if identity.deployment == "container" {
            return Ok(RecipePlan {
                identity,
                update: Update::Current,
                rollback: None,
            });
        }

        // The original is enough to recover a damaged override. Never propose
        // another store update against unverified bytes.
        let active = if identity.current == identity.original {
            None
        } else {
            match Files::archive(self, package, &identity.current) {
                Ok((_, files)) => Some(files),
                Err(err) => {
                    tracing::warn!("management recipe damaged for instance {id}: {err:#}");
                    return Ok(RecipePlan {
                        identity,
                        update: Update::Damaged,
                        rollback: None,
                    });
                }
            }
        };
        let current = active.as_ref().unwrap_or(&base);
        let rollback = active.as_ref().map(|files| files.changes_to(&base));
        let update = self.recipe_update(&identity, &original, current);
        Ok(RecipePlan {
            identity,
            update,
            rollback,
        })
    }

    // Only reconstruct a missing archive. Never overwrite an existing directory
    // whose bytes failed verification, even if the checkout has the same version.
    fn missing_recipe(&self, plan: &RecipeIdentity) -> Update {
        if valid_app_id(&plan.package)
            && plan.package != "shared"
            && let Ok((key, files)) = Files::checkout(self, &plan.package)
            && key == plan.original
            && self
                .bundle_base()
                .join(key)
                .symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            && Self::checked_manifest(&plan.package, &self.catalog_dir().join(&plan.package))
                .is_ok()
        {
            return Update::Repairable {
                changes: Files::default().changes_to(&files),
            };
        }
        Update::OriginalUnavailable
    }

    fn recipe_update(&self, plan: &RecipeIdentity, original: &Path, current: &Files) -> Update {
        let store = self.catalog_dir().join(&plan.package);
        if matches!(store.try_exists(), Ok(false)) {
            return Update::Missing;
        }
        let (key, files) = match Files::checkout(self, &plan.package) {
            Ok(pair) => pair,
            Err(err) => {
                tracing::debug!("unreadable store recipe for {}: {err:#}", plan.package);
                return Update::Unreadable;
            }
        };
        if key == plan.current {
            return Update::Current;
        }
        if key == plan.original {
            return Update::Original;
        }
        if let Err(err) = compatible(&self.root_dir, plan, original, &store) {
            tracing::debug!("incompatible store recipe for {}: {err:#}", plan.package);
            return Update::Incompatible;
        }
        Update::Available {
            candidate: key,
            changes: current.changes_to(&files),
        }
    }

    // The caller holds the package lock and the catalog write lock. Recheck the
    // selected hash against the copied bytes, never a directory supplied by a client.
    pub(crate) fn select_recipe(&self, id: i64, selection: &RecipeSelection) -> Result<()> {
        let plan = self.recipe_identity(id)?;
        ensure!(
            plan.version == selection.version
                && plan.original == selection.original
                && plan.current == selection.current
                && (selection.repair || plan.current != selection.target),
            "installed recipe changed; check again"
        );
        if selection.repair {
            ensure!(
                selection.target == plan.original
                    && matches!(self.missing_recipe(&plan), Update::Repairable { .. }),
                "only the original recipe may be repaired"
            );
            self.capture_validated_bundle(&plan.package, |_, hash| {
                ensure!(hash == plan.original, "original recipe no longer available");
                Ok(())
            })?;
            // No settings change: an active management override stays selected.
            return Ok(());
        }
        ensure!(
            plan.deployment == "standalone",
            "container recipes change only with the installed release"
        );
        let original = self.verified_dir(&plan.package, &plan.original)?;
        let revert = selection.target == plan.original;
        if !revert {
            if plan.current != plan.original {
                self.verified_dir(&plan.package, &plan.current)?;
            }
            self.capture_validated_bundle(&plan.package, |copy, hash| {
                ensure!(hash == selection.target, "store changed; check again");
                compatible(&self.root_dir, &plan, &original, copy)
            })?;
        }
        self.db.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE app_installs SET management_digest=?7,last_probed_at=0,updated_at=unixepoch()
                 WHERE id=?1 AND package=?2 AND name=?3 AND version=?4 AND deployment='standalone'
                   AND bundle_digest=?5 AND COALESCE(management_digest,bundle_digest)=?6
                   AND NOT EXISTS(SELECT 1 FROM tasks WHERE package=?2 AND status='running')",
                params![id, plan.package, plan.name, plan.version, plan.original, plan.current,
                    (!revert).then_some(selection.target.as_str())],
            )?;
            ensure!(changed == 1, "instance changed or an application task is running");
            Ok(())
        })
    }
}

fn compatible(root: &Path, plan: &RecipeIdentity, original: &Path, candidate: &Path) -> Result<()> {
    let version = &plan.version;
    ensure!(valid_release_version(version), "invalid installed version");
    let release = |dir: &Path| -> Result<Vec<u8>> {
        let version_dir = dir.join("versions").join(version);
        ensure!(
            version_dir.symlink_metadata()?.is_dir(),
            "invalid version directory"
        );
        Ok(fs::read(version_dir.join("data.yml"))?)
    };
    ensure!(
        release(original)? == release(candidate)?,
        "installed release metadata changed"
    );
    let old = CatalogService::checked_manifest(&plan.package, original)?;
    let new = CatalogService::checked_manifest(&plan.package, candidate)?;
    if let Some(spec) = new.raw.workbench.as_ref()
        && !spec.tuning.is_empty()
    {
        let root = candidate.parent().context("missing package directory")?;
        manifest::read_tuning(root, &spec.tuning)?.context("missing tuning form")?;
    }
    ensure!(
        new.fastcgi_socket() == plan.fastcgi_socket,
        "management recipe changes the installed FastCGI socket path"
    );
    ensure!(
        workbench::compatible_layout(
            root,
            version,
            old.raw.workbench.as_ref(),
            new.raw.workbench.as_ref(),
        )?,
        "incompatible service or configuration paths"
    );
    let contract = |manifest: &CachedManifest| -> Result<serde_json::Value> {
        let raw = &manifest.raw;
        ensure!(
            raw.deployment == "standalone" && manifest.versions.contains(version),
            "installed release unavailable"
        );
        let mounts: Vec<_> = raw.mounts.iter().map(|m| (&m.host, &m.container)).collect();
        Ok(serde_json::json!({
            "schema":raw.schema_version,"kind":raw.kind,"compatibility":raw.compatibility, "lifecycle":raw.lifecycle,
            "requires":raw.requires,"conflicts":raw.conflicts,"capabilities":raw.capabilities,
            "version_dir":version_subdirectory(&raw.actions,version),
            "mounts":mounts
        }))
    };
    ensure!(
        contract(&old)? == contract(&new)?,
        "incompatible installation layout or release"
    );
    Ok(())
}
