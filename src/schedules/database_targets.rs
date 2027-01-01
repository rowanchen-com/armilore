//! Explicit names are fixed at save time. An explicit "all" is resolved once per connection per run.
use crate::{
    backups::sql_batch::Source,
    databases::{self, Connection as SqlConnection},
    state::AppState,
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    profile: String,
    expected: SqlConnection,
    all: bool,
    names: Vec<String>,
}

/// A container target never resolves via a saved profile, even when their names match.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InstanceSelection {
    pub source: Source,
    all: bool,
    names: Vec<String>,
}

impl InstanceSelection {
    pub(crate) fn encode(
        &self,
        c: &Connection,
        previous: Option<i64>,
        enabled: bool,
    ) -> Result<String> {
        ensure!(
            matches!(&self.source, Source::Instance { .. }),
            "select a SQL container"
        );
        ensure!(
            self.all == self.names.is_empty(),
            "select databases or all user databases"
        );
        let mut unique = BTreeSet::new();
        for name in &self.names {
            self.source.database(name)?;
            ensure!(unique.insert(name), "duplicate database selection");
        }
        let raw = serde_json::to_string(self)?;
        if self.source.verify(c).is_err() {
            let same: bool = c.query_row(
                "SELECT EXISTS(SELECT 1 FROM schedules WHERE id=?1 AND instance_database=?2)",
                params![previous, raw],
                |row| row.get(0),
            )?;
            ensure!(
                !enabled && same,
                "database instance changed, refresh the selection"
            );
        }
        Ok(raw)
    }

    pub(super) fn load(c: &Connection, id: i64) -> Result<Option<Box<Self>>> {
        let raw = c.query_row(
            "SELECT instance_database FROM schedules WHERE id=?1 AND backup_scope='databases' AND target='instance'",
            [id], |r| r.get::<_, String>(0)).optional()?;
        raw.map(|raw| {
            let policy = serde_json::from_str::<Box<Self>>(&raw)?;
            ensure!(
                matches!(&policy.source, Source::Instance { .. })
                    && policy.all == policy.names.is_empty(),
                "invalid container SQL selection"
            );
            Ok(policy)
        })
        .transpose()
    }

    pub(super) fn accepts(&self, target: &str, name: &str) -> bool {
        self.source.label() == target
            && (self.all || self.names.iter().any(|n| n == name))
            && self.source.database(name).is_ok()
    }

    pub(super) fn snapshot(&self, c: &Connection, task: i64) -> Result<()> {
        if self.all {
            c.execute("INSERT INTO schedule_backup_results(task_id,target,database_name) VALUES(?1,?2,'')",
                params![task,self.source.label()])?;
            return Ok(());
        }
        snapshot_names(c, task, &self.source, &self.names)
    }
}

pub(crate) fn instance_selections(
    c: &Connection,
) -> Result<HashMap<i64, (InstanceSelection, bool)>> {
    let mut query = c.prepare(
        "SELECT id,instance_database FROM schedules WHERE instance_database IS NOT NULL",
    )?;
    let mut rows = query.query([])?;
    let mut entries = HashMap::new();
    while let Some(row) = rows.next()? {
        let selection = serde_json::from_str::<InstanceSelection>(&row.get::<_, String>(1)?)?;
        let changed = selection.source.verify(c).is_err();
        entries.insert(row.get(0)?, (selection, changed));
    }
    Ok(entries)
}

pub(super) fn snapshot_names(
    c: &Connection,
    task: i64,
    db: &Source,
    names: &[String],
) -> Result<()> {
    ensure!(!names.is_empty(), "empty database selection");
    let mut unique = BTreeSet::new();
    let mut save = c.prepare(
        "INSERT INTO schedule_backup_results(task_id,target,database_name) VALUES(?1,?2,?3)",
    )?;
    for name in names {
        db.database(name)?;
        ensure!(unique.insert(name), "duplicate database selection");
        save.execute(params![task, db.label(), name])?;
    }
    Ok(())
}

pub(crate) fn selections(c: &Connection) -> Result<HashMap<i64, Vec<Selection>>> {
    let mut list = HashMap::<i64, Vec<Selection>>::new();
    let mut query = c.prepare(
        "SELECT d.schedule_id,d.profile,d.database_name,p.engine,p.host,p.port,p.username
         FROM schedule_database_targets d JOIN database_profiles p ON p.name=d.profile
         ORDER BY d.schedule_id,d.profile,d.database_name",
    )?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let entries = list.entry(row.get(0)?).or_default();
        let profile: String = row.get(1)?;
        let database: String = row.get(2)?;
        if entries.last().is_none_or(|item| item.profile != profile) {
            entries.push(Selection {
                profile,
                all: database.is_empty(),
                names: Vec::new(),
                expected: SqlConnection {
                    engine: row.get(3)?,
                    host: row.get(4)?,
                    port: row.get(5)?,
                    username: row.get(6)?,
                },
            });
        }
        if !database.is_empty()
            && let Some(last) = entries.last_mut()
        {
            last.names.push(database);
        }
    }
    Ok(list)
}

pub(crate) fn save(c: &Connection, id: i64, multiple: bool, selection: &[Selection]) -> Result<()> {
    ensure!(
        multiple != selection.is_empty(),
        "select at least one SQL connection for a database set"
    );
    c.execute(
        "DELETE FROM schedule_database_targets WHERE schedule_id=?1",
        [id],
    )?;
    let mut profiles = BTreeSet::new();
    let mut insert = c.prepare(
        "INSERT INTO schedule_database_targets(schedule_id,profile,database_name) VALUES(?1,?2,?3)",
    )?;
    for entry in selection {
        ensure!(
            profiles.insert(&entry.profile),
            "duplicate database connection"
        );
        let engine = &entry.expected.engine;
        ensure!(
            matches!(engine.as_str(), "mysql" | "postgres"),
            "select a SQL connection"
        );
        entry.expected.check_profile(c, &entry.profile)?;
        ensure!(
            entry.all == entry.names.is_empty(),
            "choose either all user databases or specific names"
        );
        if entry.all {
            // This empty marker is expanded before any export. It must never reach a dump tool.
            insert.execute(params![id, entry.profile, ""])?;
        }
        for name in entry.names.iter().collect::<BTreeSet<_>>() {
            databases::validate_database(engine, name)?;
            ensure!(
                databases::application_database(engine, name),
                "select a user database"
            );
            insert.execute(params![id, entry.profile, name])?;
        }
    }
    Ok(())
}

pub(super) fn snapshot(c: &Connection, schedule: i64, task: i64) -> Result<()> {
    let count = c.execute(
        "INSERT INTO schedule_backup_results(task_id,target,database_name)
         SELECT ?1,profile,database_name FROM schedule_database_targets WHERE schedule_id=?2",
        params![task, schedule],
    )?;
    ensure!(count > 0, "empty database selection");
    Ok(())
}

async fn inventory(
    state: &AppState,
    profile: &str,
    instance: Option<&InstanceSelection>,
) -> Result<BTreeSet<String>> {
    if let Some(selection) = instance {
        ensure!(
            selection.all && selection.source.label() == profile,
            "database selection changed"
        );
        return selection.source.inventory(state).await;
    }
    let db = databases::load_profile(state, profile)?;
    let names = db
        .databases()
        .await?
        .into_iter()
        .filter(|name| databases::application_database(&db.connection.engine, name))
        .collect::<BTreeSet<_>>();
    ensure!(!names.is_empty(), "no accessible user databases");
    Ok(names)
}

/// Resolve each dynamic target independently. A failed listing remains visible in the report
/// and cannot turn into a whole-server dump or an unbounded retry.
pub(super) async fn expand(
    state: &AppState,
    task: i64,
    control: &mut crate::tasks::Control,
    instance: Option<&InstanceSelection>,
) -> Result<bool> {
    let targets = state.db.with_conn(|c| {
        let mut query = c.prepare(
            "SELECT id,target FROM schedule_backup_results
             WHERE task_id=?1 AND website_id=0 AND database_name=''
               AND status='pending' ORDER BY id",
        )?;
        let rows = query.query_map([task], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for (id, profile) in targets {
        let names: Result<BTreeSet<String>> = tokio::select! {
            biased;
            _ = control.requested() => return Ok(false),
            result = inventory(state, &profile, instance) => result,
        };
        state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            match names {
                Ok(names) => {
                    let removed = tx.execute(
                        "DELETE FROM schedule_backup_results WHERE id=?1
                         AND task_id=?2 AND status='pending'",
                        params![id, task],
                    )?;
                    ensure!(removed == 1, "database selection changed");
                    let mut insert = tx.prepare(
                        "INSERT INTO schedule_backup_results(task_id,target,database_name)
                         VALUES(?1,?2,?3)",
                    )?;
                    for name in names {
                        insert.execute(params![task, profile, name])?;
                    }
                }
                Err(error) => {
                    let detail = format!("{error:#}");
                    tx.execute(
                        "UPDATE schedule_backup_results SET status='failed',detail=?2 WHERE id=?1",
                        params![id, detail],
                    )?;
                    tx.execute(
                        "UPDATE tasks SET output=output||?2 WHERE id=?1",
                        params![task, format!("[failed] {profile} · {detail}\n")],
                    )?;
                }
            }
            tx.commit()?;
            Ok(())
        })?;
    }
    Ok(true)
}
