//! The SQL endpoint recorded with a backup selection never contains credentials.
use super::inventory::Inventory;
use crate::{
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
use std::{path::PathBuf, sync::Arc};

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

pub(in crate::backups) struct Export {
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
                   AND installed_at=?4 AND version=?5 AND deployment='container')",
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
        Ok(())
    }

    pub(in crate::backups) async fn pin(&self, state: &AppState) -> Result<target::Pinned> {
        let Self::Instance {
            instance, engine, ..
        } = self
        else {
            anyhow::bail!("expected a SQL container")
        };
        let pin = Target::Instance(*instance).pin(state).await?;
        // Recheck after taking the instance and endpoint locks. A reinstall
        // or container update may have happened while the previous item ran.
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
            "the SQL container does not support restorable database exports"
        );
        Ok(pin)
    }

    pub(crate) async fn inventory(
        &self,
        state: &AppState,
    ) -> Result<std::collections::BTreeSet<String>> {
        let pin = self.pin(state).await?;
        let names = databases::inventory::database_rows(&pin.source)
            .await?
            .into_iter()
            .filter_map(|row| row.into_iter().next())
            .filter(|name| databases::application_database(self.engine(), name))
            .collect::<std::collections::BTreeSet<_>>();
        ensure!(!names.is_empty(), "no accessible user databases");
        Ok(names)
    }

    pub(in crate::backups) async fn export(
        &self,
        pin: Arc<target::Pinned>,
        database: &str,
        path: PathBuf,
        task: Option<i64>,
    ) -> Result<Export> {
        self.database(database)?;
        let settings = pin
            .source
            .database_settings(database)
            .await?
            .context("database not found")?;
        let inventory = Inventory::capture(&pin.source, database).await?;
        let (bin, command) = super::dump::backup(pin.source.profile(), database, true).await?;
        let worker = pin.clone();
        let dst = path.clone();
        tokio::task::spawn_blocking(move || {
            let _reservation = worker;
            super::stream_sql_dump_gzip(command, bin, &dst, task)
        })
        .await??;
        let result: Result<Export> = async {
            ensure!(
                pin.source.database_settings(database).await?.as_ref() == Some(&settings),
                "database settings changed during backup"
            );
            ensure!(
                Inventory::capture(&pin.source, database).await? == inventory,
                "database object counts or server version changed during backup"
            );
            Ok(Export {
                defaults: serde_json::to_string(&settings.defaults)?,
                inventory: serde_json::to_string(&inventory)?,
            })
        }
        .await;
        if result.is_err() {
            std::fs::remove_file(path).context("could not discard an inconsistent dump")?;
        }
        result
    }
}

/// A destructive operation already owns the backup and endpoint locks. Register
/// its safety copy as a normal instance backup without reacquiring either lock.
pub(crate) async fn safety_copy(
    state: &AppState,
    instance: i64,
    pin: Arc<target::Pinned>,
    database: &str,
    task: Option<i64>,
) -> Result<i64> {
    use crate::backups::{BackupSource, BackupTask, create_locked, restore::verify_safety};
    let Client::Installed {
        profile,
        dir,
        sql_import: true,
        ..
    } = &pin.source
    else {
        anyhow::bail!("expected a restorable SQL container")
    };
    let source = state.db.with_conn(|c| {
        Ok(c.query_row(
            "SELECT package,name,installed_at,version FROM app_installs
             WHERE id=?1 AND deployment='container' AND installed_at=?2",
            params![instance, profile.created_at],
            |r| {
                Ok(Source::Instance {
                    instance,
                    package: r.get(0)?,
                    name: r.get(1)?,
                    installed_at: r.get(2)?,
                    version: r.get(3)?,
                    engine: profile.connection.engine.clone(),
                })
            },
        )?)
    })?;
    ensure!(
        dir == &state.layout.docker_dir.join("apps").join(source.label()),
        "database container changed before safety backup"
    );
    let copy = create_locked(
        state,
        "instance_database",
        source.label(),
        0,
        database,
        task.map(BackupTask::Single),
        Some(BackupSource::Instance(&source, pin)),
    )
    .await?;
    verify_safety(state, "instance_database", &copy).await
}
