//! Restore ledger-backed native SQL archives via the pinned instance recipe.
//! Inspection reads metadata only. No download, creation or import until submission.
use super::{RestoreTarget, begin, finish};
use crate::{
    backups::{
        copies,
        database::inventory::{Conflict, Inventory},
        jobs::append_stage,
        record_path, snapshots,
        sql_batch::Source,
    },
    catalog::archives,
    databases::{
        bindings::Bindings,
        creation::{Defaults, Existing},
        diagnostics::Source as Client,
        target::{self, Pinned},
    },
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    database: String,
    sha256: String,
    storage_id: Option<i64>,
    destination: Box<Source>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    selection: Selection,
    revision: String,
    confirmation: String,
}

#[derive(Serialize)]
pub(crate) struct Plan {
    instance: i64,
    server_version: String,
    inventory: Inventory,
    database: String,
    retrieve: bool,
    existing: Option<Existing>,
    archived: Defaults,
    sessions: u64,
    occupied: bool,
    conflict: Option<Conflict>,
    sites: BTreeSet<String>,
    schedules: BTreeSet<String>,
    revision: String,
}

struct Ready {
    filename: String,
    pin: Pinned,
    plan: Plan,
}

#[derive(Deserialize)]
struct Usage {
    occupied: u64,
    sessions: u64,
}

// A zero table count does not rule out functions, views, events or independent
// sequences. The installed recipe repeats its empty-database check at import.
async fn usage(client: &Client, database: &str) -> Result<Usage> {
    let query = if client.engine() == "mysql" {
        "SELECT HEX(JSON_OBJECT('occupied',CAST((
             EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE())
          OR EXISTS (SELECT 1 FROM information_schema.routines WHERE routine_schema=DATABASE())
          OR EXISTS (SELECT 1 FROM information_schema.events WHERE event_schema=DATABASE())
        ) AS UNSIGNED),'sessions',(SELECT COUNT(*) FROM information_schema.PROCESSLIST
              WHERE DB=DATABASE() AND ID<>CONNECTION_ID())))"
    } else {
        "SELECT json_build_object('occupied',(
             EXISTS (SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema'))
          OR EXISTS (SELECT 1 FROM pg_depend WHERE refclassid='pg_namespace'::regclass AND refobjid='public'::regnamespace)
          OR EXISTS (SELECT 1 FROM pg_extension WHERE extname<>'plpgsql')
          OR EXISTS (SELECT 1 FROM pg_largeobject_metadata)
          OR EXISTS (SELECT 1 FROM pg_event_trigger)
          OR EXISTS (SELECT 1 FROM pg_publication)
          OR EXISTS (SELECT 1 FROM pg_subscription WHERE subdbid=d.oid)
        )::integer,'sessions',(SELECT COUNT(*) FROM pg_stat_activity WHERE datid=d.oid AND pid<>pg_backend_pid()))
        FROM pg_database d WHERE datname=current_database() AND NOT datistemplate"
    };
    client
        .rows::<Usage>(Some(database), query)
        .await?
        .pop()
        .context("cannot inspect destination database")
}

impl Plan {
    fn check(&self) -> Result<()> {
        ensure!(!self.occupied, "choose a new or empty database");
        ensure!(
            self.sessions == 0,
            "close database sessions before restoring"
        );
        match &self.conflict {
            Some(Conflict::Version) => {
                anyhow::bail!("destination database version is older than the archive")
            }
            Some(Conflict::CaseMode) => anyhow::bail!("MySQL table name case settings differ"),
            Some(Conflict::Defaults) => {
                anyhow::bail!("destination database defaults differ from the archive")
            }
            None => Ok(()),
        }
    }
}

impl Selection {
    fn instance(&self) -> Result<i64> {
        match self.destination.as_ref() {
            Source::Instance { instance, .. } if *instance > 0 => Ok(*instance),
            _ => anyhow::bail!("select a native SQL instance"),
        }
    }

    fn check_source(&self, original: &Source, record: &RestoreTarget) -> Result<Option<Conflict>> {
        let Source::Instance {
            instance,
            name,
            version,
            package,
            ..
        } = original
        else {
            anyhow::bail!("missing native backup source")
        };
        ensure!(
            *instance == record.install_id
                && name == &record.target_name
                && version == &record.app_version,
            "native backup source changed"
        );
        let Source::Instance {
            package: requested,
            version: installed,
            ..
        } = self.destination.as_ref()
        else {
            anyhow::bail!("select a native SQL instance")
        };
        // MySQL-compatible recipes can have different archive formats and flags.
        ensure!(
            package == requested && original.engine() == self.destination.engine(),
            "select an instance of the same database package"
        );
        original.database(&record.database)?;
        self.destination.database(&self.database)?;
        let compatible = installed == version
            || (!installed.is_empty()
                && !version.is_empty()
                && crate::catalog::compare_version(installed, version).is_ge());
        Ok((!compatible).then_some(Conflict::Version))
    }

    async fn inspect(&self, state: &AppState, id: i64) -> Result<Ready> {
        let record = RestoreTarget::load(state, id)?;
        ensure!(
            record.scope == "native_database"
                && record.expected_sha == self.sha256
                && !record.database.is_empty(),
            "native backup selection changed"
        );
        let source: Source = serde_json::from_str(&record.source_ref)?;
        let package_conflict = self.check_source(&source, &record)?;
        let instance = self.instance()?;
        let path = record_path(state, &record.scope, &record.filename)?;
        let retrieve = match path.symlink_metadata() {
            Ok(meta) => {
                ensure!(meta.is_file() && meta.len() > 0, "invalid local archive");
                false
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let storage = self
                    .storage_id
                    .context("local backup no longer available, review the cloud copy")?;
                copies::RemoteCopy::load(state, id)?.confirm(storage, &self.sha256)?;
                true
            }
            Err(e) => return Err(e.into()),
        };
        let pin = self.destination.pin(state).await?;
        let client = &pin.source;
        let server = client.creation_server().await?;
        let inventory: Inventory = serde_json::from_str(
            record
                .native_inventory
                .as_deref()
                .context("missing database inventory")?,
        )?;
        let server_conflict = inventory.conflict(client.engine(), &server);
        let port = server["port"].as_i64().context("missing database port")?;
        let links = Bindings::for_native_database(
            &state.db,
            client.engine(),
            port,
            instance,
            &self.database,
        )?;
        let archived: Defaults = serde_json::from_str(
            record
                .database_defaults
                .as_deref()
                .context("missing database defaults")?,
        )?;
        let existing = client.database_settings(&self.database).await?;
        if existing.is_none() {
            crate::databases::creation::statement(
                client.engine(),
                &self.database,
                Some(&archived),
            )?;
        }
        let usage = if existing.is_some() {
            usage(client, &self.database).await?
        } else {
            Usage {
                occupied: 0,
                sessions: 0,
            }
        };
        let incompatible = existing
            .as_ref()
            .is_some_and(|now| now.defaults != archived);
        let identity = json!([
            id,
            record.filename,
            record.expected_sha,
            record.source_ref,
            record.database,
            self.destination,
            inventory,
            self.database,
            server,
            existing,
            archived,
            links.sites,
            links.schedules
        ]);
        let revision = snapshots::digest_reader(serde_json::to_vec(&identity)?.as_slice())?;
        let plan = Plan {
            instance,
            inventory,
            server_version: server["version"]
                .as_str()
                .context("missing server version")?
                .to_owned(),
            database: self.database.clone(),
            retrieve,
            existing,
            archived,
            sessions: usage.sessions,
            occupied: usage.occupied != 0,
            conflict: package_conflict
                .or(server_conflict)
                .or(incompatible.then_some(Conflict::Defaults)),
            sites: links.sites,
            schedules: links.schedules,
            revision,
        };
        Ok(Ready {
            filename: record.filename,
            pin,
            plan,
        })
    }

    pub(crate) async fn review(&self, state: &AppState, id: i64) -> Result<Plan> {
        Ok(self.inspect(state, id).await?.plan)
    }
}

impl Request {
    pub(in crate::backups) fn label(&self, id: i64) -> Result<String> {
        ensure!(
            self.revision.len() == 64
                && self.revision.bytes().all(|b| b.is_ascii_hexdigit())
                && self.confirmation == self.selection.database,
            "review and confirm the destination database name"
        );
        crate::backups::sql_batch::validate_native_name(&self.confirmation)?;
        Ok(format!(
            "#{id} → #{} / {}",
            self.selection.instance()?,
            self.confirmation
        ))
    }

    pub(in crate::backups) async fn execute(
        self,
        state: &AppState,
        id: i64,
        task: i64,
    ) -> Result<String> {
        let initial = self.selection.inspect(state, id).await?;
        initial.plan.check()?;
        ensure!(
            initial.plan.revision == self.revision,
            "database selection changed, review again"
        );
        let retrieve = initial.plan.retrieve;
        let instance = initial.plan.instance;
        let filename = initial.filename.clone();
        // Keep the job's backup lock but release the SQL and app locks during cloud I/O.
        drop(initial);
        if retrieve {
            append_stage(state, task, "retrieve", &filename)?;
            copies::retrieve(state, id).await?;
        }
        append_stage(state, task, "verifying", &filename)?;
        let path = record_path(state, "native_database", &filename)?;
        let sha = tokio::task::spawn_blocking(move || snapshots::digest(&path)).await??;
        ensure!(
            sha == self.selection.sha256,
            "archive checksum differs from the backup record"
        );
        let ready = self.selection.inspect(state, id).await?;
        ready.plan.check()?;
        ensure!(
            !ready.plan.retrieve && ready.plan.revision == self.revision,
            "database or instance changed while preparing restore"
        );
        let package = target::native_name(&state.db, instance)?
            .context("destination database instance removed")?;
        let pkg = target::native_package(state, &package, instance)?;
        let (revision, checksum) =
            archives::published_identity(&pkg, &state.layout.backup_dir, instance, &filename)?;
        ensure!(
            checksum == sha,
            "archive checksum file differs from the backup record"
        );
        let name = &ready.plan.database;
        let destination = format!(
            "{} #{instance} / {name}",
            self.selection.destination.label()
        );
        begin(
            state,
            id,
            0,
            Some((name, self.selection.destination.as_ref())),
        )?;
        let result: Result<()> = async {
            let client = &ready.pin.source;
            if ready.plan.existing.is_none() {
                append_stage(state, task, "recreating", name)?;
                client
                    .create_empty(name, Some(&ready.plan.archived))
                    .await
                    .context(
                        "could not confirm creation, inspect the destination before retrying",
                    )?;
                append_stage(state, task, "recreated", name)?;
            }
            let current = client
                .database_settings(name)
                .await?
                .context("destination database unavailable")?;
            ensure!(
                ready
                    .plan
                    .existing
                    .as_ref()
                    .is_none_or(|previous| *previous == current)
                    && ready.plan.archived == current.defaults,
                "database changed, import stopped before writing data"
            );
            let status = usage(client, name).await?;
            ensure!(
                status.sessions == 0 && status.occupied == 0,
                "destination is no longer empty or idle"
            );
            archives::verify(
                &pkg,
                &state.layout.backup_dir,
                instance,
                &filename,
                &revision,
            )?;
            append_stage(state, task, "importing", name)?;
            client
                .restore_empty(name, &filename)
                .await
                .context("restore failed, inspect the retained database before retrying")?;
            ensure!(
                client.database_settings(name).await?.as_ref() == Some(&current),
                "import finished but the destination database identity changed"
            );
            append_stage(state, task, "native_verify", name)?;
            let restored = Inventory::capture(client, name).await
                .context("import finished but object counts could not be checked, inspect the retained database")?;
            ready.plan.inventory.verify(&restored)?;
            append_stage(state, task, "native_verified", name)?;
            Ok(())
        }
        .await;
        let error = result.as_ref().err().map(|err| format!("{err:#}"));
        finish(state, id, error.as_deref(), None)?;
        result?;
        Ok(format!(
            "[progress] 100\n[backup restored] #{id} · {destination}"
        ))
    }
}
