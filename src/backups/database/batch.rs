//! The SQL endpoint recorded with a backup selection never contains credentials.
use super::inventory::Inventory;
use crate::{
    catalog::archives,
    databases::{
        self, Connection,
        diagnostics::Source as Client,
        target::{self, Target},
    },
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Source {
    Profile {
        profile: String,
        expected: Connection,
        created_at: i64,
    },
    Instance {
        instance: i64,
        package: String,
        name: String,
        installed_at: i64,
        version: String,
        engine: String,
    },
}

pub(in crate::backups) struct NativeExport {
    pub archive: Archive,
    pub defaults: String,
    pub inventory: String,
}

impl Source {
    pub(crate) fn label(&self) -> &str {
        match self {
            Self::Profile { profile, .. } => profile,
            Self::Instance { name, .. } => name,
        }
    }

    pub(crate) fn engine(&self) -> &str {
        match self {
            Self::Profile { expected, .. } => &expected.engine,
            Self::Instance { engine, .. } => engine,
        }
    }

    pub(crate) fn verify(&self, c: &rusqlite::Connection) -> Result<()> {
        ensure!(
            matches!(self.engine(), "mysql" | "postgres"),
            "select a SQL connection"
        );
        let same: bool = match self {
            Self::Profile {
                profile,
                expected,
                created_at,
            } => {
                expected.check_profile(c, profile)?;
                c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM database_profiles WHERE name=?1 AND created_at=?2)",
                    params![profile,created_at],|r|r.get(0))?
            }
            Self::Instance {
                instance,
                package,
                name,
                installed_at,
                version,
                ..
            } => c.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1 AND package=?2 AND name=?3
                   AND installed_at=?4 AND version=?5 AND deployment='standalone')",
                params![instance, package, name, installed_at, version],
                |r| r.get(0),
            )?,
        };
        ensure!(same, "database source changed, refresh the selection");
        Ok(())
    }

    pub(crate) fn database(&self, name: &str) -> Result<()> {
        databases::validate_database(self.engine(), name)?;
        ensure!(
            databases::application_database(self.engine(), name),
            "select a user database"
        );
        if matches!(self, Self::Instance { .. }) {
            validate_native_name(name)?;
        }
        Ok(())
    }

    pub(in crate::backups) async fn pin(&self, state: &AppState) -> Result<target::Pinned> {
        let Self::Instance {
            instance, engine, ..
        } = self
        else {
            anyhow::bail!("expected a native SQL instance")
        };
        let pin = Target::Instance(*instance).pin(state).await?;
        // Recheck after taking the instance and endpoint locks. A reinstall
        // or recipe update may have happened while the previous item ran.
        state.db.with_conn(|c| self.verify(c))?;
        ensure!(
            pin.source.engine() == engine.as_str(),
            "database engine changed"
        );
        ensure!(
            matches!(
                &pin.source,
                Client::Installed {
                    sql_import: true,
                    ..
                }
            ),
            "update the installed recipe to support restorable database exports"
        );
        Ok(pin)
    }

    pub(crate) async fn inventory(
        &self,
        state: &AppState,
    ) -> Result<std::collections::BTreeSet<String>> {
        let Self::Instance {
            instance, package, ..
        } = self
        else {
            anyhow::bail!("expected a native SQL instance")
        };
        let pin = self.pin(state).await?;
        let Client::Installed {
            dir, script, root, ..
        } = &pin.source
        else {
            anyhow::bail!("expected a native SQL instance")
        };
        let pkg = target::native_package(state, package, *instance)?;
        let names = databases::inventory::database_rows(&pkg, dir, script, root)
            .await?
            .into_iter()
            .filter_map(|row| row.into_iter().next())
            .filter(|name| databases::application_database(self.engine(), name))
            .collect::<std::collections::BTreeSet<_>>();
        ensure!(!names.is_empty(), "no accessible user databases");
        Ok(names)
    }

    pub(in crate::backups) async fn export_native(
        &self,
        state: &AppState,
        database: &str,
    ) -> Result<NativeExport> {
        let Self::Instance { instance, .. } = self else {
            anyhow::bail!("expected a native SQL instance")
        };
        self.database(database)?;
        let pin = self.pin(state).await?;
        let settings = pin
            .source
            .database_settings(database)
            .await?
            .context("database not found")?;
        let inventory = Inventory::capture(&pin.source, database).await?;
        let archive = publish(state, *instance, &pin.source, database).await?;
        ensure!(
            pin.source.database_settings(database).await?.as_ref() == Some(&settings),
            "database settings changed during backup"
        );
        ensure!(
            Inventory::capture(&pin.source, database).await? == inventory,
            "database object counts or server version changed during backup, retry after schema changes finish"
        );
        Ok(NativeExport {
            archive,
            defaults: serde_json::to_string(&settings.defaults)?,
            inventory: serde_json::to_string(&inventory)?,
        })
    }
}

pub(crate) fn validate_native_name(name: &str) -> Result<()> {
    ensure!(
        (1..=48).contains(&name.len())
            && name.as_bytes()[0].is_ascii_lowercase()
            && name
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_'),
        "native recipe does not support this database name"
    );
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct Archive {
    pub instance: i64,
    pub name: String,
    pub revision: String,
    #[serde(skip)]
    pub sha256: String,
}

/// Imports and explicit exports must produce the same selectable, checksummed archive.
pub(super) async fn publish(
    state: &AppState,
    instance: i64,
    source: &Client,
    database: &str,
) -> Result<Archive> {
    let response = source.native_dump(database).await?;
    let file = Path::new(response.trim());
    let name = file
        .file_name()
        .and_then(|s| s.to_str())
        .context("missing native archive")?;
    ensure!(
        file.parent() == Some(state.layout.backup_dir.as_path())
            && name.contains(&format!("-db-{database}-")),
        "unexpected native archive"
    );
    let name = name.to_owned();
    let state = state.clone();
    tokio::task::spawn_blocking(move || -> Result<Archive> {
        let package =
            target::native_name(&state.db, instance)?.context("missing native instance")?;
        let pkg = target::native_package(&state, &package, instance)?;
        let (revision, sha256) =
            archives::published_identity(&pkg, &state.layout.backup_dir, instance, &name)?;
        Ok(Archive {
            instance,
            name,
            revision,
            sha256,
        })
    })
    .await?
}
