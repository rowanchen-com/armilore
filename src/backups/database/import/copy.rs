//! Copy a single database. Both endpoints stay pinned until verification.
//! The user can cancel the export. Once CREATE succeeds never drop the copy.
mod export;
mod inventory;

use super::{check_database, client, review, server_identity, stream::Format, target_label};
use crate::{
    backups::{jobs::append_stage, snapshots},
    databases::{
        creation,
        diagnostics::Source,
        target::{Pinned, Target},
        validate_name, validate_sql_ident,
    },
    state::AppState,
    tasks::{Cancelled, Control},
};
use anyhow::{Context, Result, ensure};
use inventory::Inventory;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    target: Target,
    database: String,
    destination: Option<Target>,
    verify_rows: bool,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    selection: Selection,
    revision: String,
    confirmation: String,
}

#[derive(Serialize)]
pub(crate) struct Review {
    source: String,
    destination: String,
    source_version: String,
    destination_version: String,
    #[serde(flatten)]
    impact: review::Impact,
    revision: String,
    #[serde(skip)]
    inventory: Inventory,
}

struct Servers {
    from: Pinned,
    other: Option<Pinned>,
}
impl Servers {
    fn to(&self) -> &Pinned {
        self.other.as_ref().unwrap_or(&self.from)
    }
}

impl Selection {
    fn names(&self) -> Result<()> {
        validate_name(&self.database)?;
        ensure!(
            !self.database.is_empty() && validate_sql_ident(&self.name)? == self.name,
            "select the source and a new database name"
        );
        if self.destination.is_none() {
            ensure!(
                !self.database.eq_ignore_ascii_case(&self.name),
                "select a different database name"
            );
        }
        Ok(())
    }

    async fn pin(&self, state: &AppState) -> Result<Servers> {
        self.names()?;
        let from = self.target.pin(state).await?;
        let other = match &self.destination {
            // Keep the first pin for the whole operation, including when both
            // containers share an application-level deployment lock.
            Some(target) => Some(target.pin_after(state, &from).await?),
            None => None,
        };
        let servers = Servers { from, other };
        for pin in [&servers.from, servers.to()] {
            ensure!(
                !matches!(
                    pin.source,
                    Source::Installed {
                        sql_copy: false,
                        ..
                    }
                ),
                "this SQL container does not support copying databases"
            );
        }
        let source = &servers.from.source;
        let destination = &servers.to().source;
        ensure!(
            source.engine() == destination.engine(),
            "select a matching database engine"
        );
        check_database(&self.database, source)?;
        check_database(&self.name, destination)?;
        Ok(servers)
    }

    async fn inspect(&self, state: &AppState, servers: &Servers) -> Result<Review> {
        let from = &servers.from;
        let to = servers.to();
        let identity = inventory::destination(state, &to.source, &self.name).await?;
        let impact = review::inspect(state, &from.source, &self.database).await?;
        if from.source.engine() == "postgres" {
            let source_major = impact
                .server
                .get("major")
                .and_then(|v| v.as_u64())
                .context("missing PostgreSQL source version")?;
            let target_major = identity["major"]
                .as_u64()
                .context("missing PostgreSQL destination version")?;
            ensure!(
                target_major >= source_major,
                "destination PostgreSQL major version is older than the source"
            );
        } else {
            ensure!(
                impact.server.get("case_mode") == identity.get("case_mode"),
                "MySQL table name case settings differ"
            );
        }
        let inventory = Inventory::load(&from.source, &self.database).await?;
        creation::statement(
            to.source.engine(),
            &self.name,
            Some(&inventory.settings.defaults),
        )?;
        let fingerprint = serde_json::to_vec(&json!([
            from.name,
            server_identity(from),
            from.source.engine(),
            self.database,
            self.verify_rows,
            impact.identity(),
            inventory,
            to.name,
            server_identity(to),
            identity,
            self.name
        ]))?;
        Ok(Review {
            source: from.name.clone(),
            destination: to.name.clone(),
            source_version: impact
                .server
                .get("version")
                .and_then(|v| v.as_str())
                .context("missing database server version")?
                .to_owned(),
            destination_version: identity["version"]
                .as_str()
                .context("missing database server version")?
                .to_owned(),
            impact,
            inventory,
            revision: snapshots::digest_reader(fingerprint.as_slice())?,
        })
    }

    pub(crate) async fn review(&self, state: &AppState) -> Result<Review> {
        let servers = self.pin(state).await?;
        self.inspect(state, &servers).await
    }
}

impl Request {
    pub(crate) fn label(&self) -> Result<String> {
        let selection = &self.selection;
        selection.names()?;
        ensure!(
            self.confirmation == selection.name
                && self.revision.len() == 64
                && self.revision.bytes().all(|b| b.is_ascii_hexdigit()),
            "review and confirm the destination database name"
        );
        let source = target_label(&selection.target)?;
        let destination =
            target_label(selection.destination.as_ref().unwrap_or(&selection.target))?;
        Ok(format!(
            "{source} / {} → {destination} / {}",
            selection.database, selection.name
        ))
    }

    pub(in crate::backups) async fn execute(self, state: &AppState, task: i64) -> Result<String> {
        self.label()?;
        let mut control = Control::register(task)?;
        let selection = self.selection;
        let servers = selection.pin(state).await?;
        let initial = selection.inspect(state, &servers).await?;
        ensure!(
            initial.revision == self.revision,
            "database copy plan changed, review again"
        );
        let source = &servers.from.source;
        let target = &servers.to().source;
        let from = &selection.database;
        let name = &selection.name;
        let postgres = source.engine() == "postgres";
        let format = if postgres {
            Format::Custom
        } else {
            Format::Sql
        };
        let (export, import) = export::clients(source, target, from, name, format).await?;
        let counts = if selection.verify_rows {
            append_stage(state, task, "copy_count", from)?;
            Some(tokio::select! {
                biased;
                _=control.requested()=>return Err(Cancelled.into()),
                counts=initial.inventory.counts(source,from)=>counts?,
            })
        } else {
            None
        };
        append_stage(state, task, "copy_export", from)?;
        let file = export::stage(
            export,
            state.layout.backup_dir.clone(),
            format,
            task,
            &mut control,
        )
        .await?;
        ensure!(
            selection.inspect(state, &servers).await?.revision == self.revision,
            "database copy plan changed during export, destination not created"
        );
        if control.close().is_some() {
            return Err(Cancelled.into());
        }
        append_stage(state, task, "copy_create", name)?;
        target
            .create_empty(name, Some(&initial.inventory.settings.defaults))
            .await?;
        let empty = Inventory::load(target, name).await?;
        ensure!(
            empty.settings.defaults == initial.inventory.settings.defaults
                && empty.objects.is_empty(),
            "new database is not empty or has different defaults, import stopped"
        );
        let impact = review::inspect(state, target, name).await?;
        ensure!(
            impact.sessions == 0 && impact.sites.is_empty() && impact.schedules.is_empty(),
            "new database is already in use, import stopped"
        );
        append_stage(state, task, "importing", name)?;
        let db = state.db.clone();
        // Keep both reservations in the blocking worker even if its caller is dropped.
        let servers = tokio::task::spawn_blocking(move || -> Result<Servers> {
            client::run(import, file, format, postgres, db, task)
                .context("import failed, new database retained for inspection")?;
            Ok(servers)
        })
        .await??;
        append_stage(state, task, "copy_verify", name)?;
        let final_inventory = Inventory::load(&servers.to().source, name).await?;
        ensure!(
            final_inventory.settings == empty.settings
                && final_inventory.objects == initial.inventory.objects,
            "copied database settings or relation list differ, new database retained for inspection"
        );
        if let Some(expected) = counts {
            append_stage(state, task, "copy_count", name)?;
            let actual = final_inventory.counts(&servers.to().source, name).await?;
            ensure!(
                actual == expected,
                "table row counts differ from the source at export start, new database retained for inspection"
            );
            let total = actual.iter().map(|n| u128::from(*n)).sum::<u128>();
            append_stage(state, task, "copy_rows", &total.to_string())?;
        }
        Ok(format!("[progress] 100\n[backup copy_done] {name}"))
    }
}
