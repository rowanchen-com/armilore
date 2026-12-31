//! Reserve a one-off selection without creating a schedule or a retention policy.
use super::{Job, Origin};
use crate::{
    backups::sql_batch::Source,
    schedules::{BackupRetry, site_targets},
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Site {
    id: i64,
    revision: i64,
}

pub(crate) fn source_changed(c: &Connection, raw: &str) -> Result<bool> {
    Ok(serde_json::from_str::<Source>(raw)?.verify(c).is_err())
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Websites {
        sites: Vec<Site>,
        storage_id: i64,
        storage_revision: i64,
        include_site_databases: bool,
    },
    Databases {
        source: Source,
        names: Vec<String>,
        storage_id: i64,
        storage_revision: i64,
    },
    Retry {
        retry: BackupRetry,
    },
}

/// Persist only non-secret fields. The password is read at export time.
pub(super) struct Plan {
    storage: i64,
    revision: i64,
    include: bool,
    pub(super) source: Option<Source>,
}

impl Plan {
    pub(super) fn load(c: &Connection, task: i64) -> Result<Option<Self>> {
        let row = c
            .query_row(
                "SELECT storage_id, storage_revision, include_site_databases, sql_profile
             FROM manual_backup_sets WHERE task_id=?1 AND retried_by IS NULL",
                [task],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((storage, revision, include, source)) = row else {
            return Ok(None);
        };
        Ok(Some(Self {
            storage,
            revision,
            include,
            source: source.as_deref().map(serde_json::from_str).transpose()?,
        }))
    }

    pub(super) fn accepts(&self, target: &str, sql: bool) -> bool {
        match &self.source {
            Some(p) => sql && p.label() == target,
            None => !sql,
        }
    }

    pub(super) fn verify(&self, c: &Connection) -> Result<()> {
        crate::storage::targets::verify(c, self.storage, self.revision)?;
        if let Some(db) = &self.source {
            db.verify(c)?;
        }
        Ok(())
    }

    fn action(&self) -> &'static str {
        if self.source.is_some() {
            "database.backup"
        } else {
            "website.backup"
        }
    }

    fn start(&self, c: &Connection, count: usize) -> Result<i64> {
        self.verify(c)?;
        let label = match &self.source {
            Some(db) => format!("{} × {count}", db.label()),
            None => format!("× {count}"),
        };
        c.execute(
            "INSERT INTO tasks(action,target,status,created_at) VALUES(?1,?2,'running',unixepoch())",
            params![self.action(),label],
        )?;
        let task = c.last_insert_rowid();
        let source = self
            .source
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        c.execute(
            "INSERT INTO manual_backup_sets(task_id,storage_id,storage_revision,include_site_databases,sql_profile)
             VALUES(?1,?2,?3,?4,?5)",
            params![task,self.storage,self.revision,self.include,source],
        )?;
        Ok(task)
    }
}

fn snapshot_sites(c: &Connection, task: i64, sites: Vec<Site>, include: bool) -> Result<()> {
    let mut unique = HashSet::new();
    let mut save = c.prepare(
        "INSERT INTO schedule_backup_results(task_id,website_id,revision,target)
         SELECT ?1,id,revision,primary_domain FROM websites
         WHERE id=?2 AND revision=?3 AND site_type IN ('static','php')",
    )?;
    for site in sites {
        ensure!(
            site.id > 0 && unique.insert(site.id),
            "invalid or duplicate website"
        );
        ensure!(
            save.execute(params![task, site.id, site.revision])? == 1,
            "website #{} was modified or removed, refresh the selection",
            site.id
        );
    }
    if include {
        site_targets::capture_databases(c, task)?;
    }
    Ok(())
}

impl Request {
    fn reserve(self, c: &Connection) -> Result<(i64, Plan)> {
        let tx = c.unchecked_transaction()?;
        let (task, plan) = match self {
            Self::Websites {
                sites,
                storage_id,
                storage_revision,
                include_site_databases,
            } => {
                ensure!((1..=100).contains(&sites.len()), "select 1 to 100 websites");
                let plan = Plan {
                    storage: storage_id,
                    revision: storage_revision,
                    include: include_site_databases,
                    source: None,
                };
                let task = plan.start(&tx, sites.len())?;
                snapshot_sites(&tx, task, sites, plan.include)?;
                (task, plan)
            }
            Self::Databases {
                source,
                names,
                storage_id,
                storage_revision,
            } => {
                ensure!(!names.is_empty(), "select at least one database");
                let plan = Plan {
                    storage: storage_id,
                    revision: storage_revision,
                    include: false,
                    source: Some(source),
                };
                let task = plan.start(&tx, names.len())?;
                crate::schedules::database_targets::snapshot_names(
                    &tx,
                    task,
                    plan.source.as_ref().context("missing SQL profile")?,
                    &names,
                )?;
                (task, plan)
            }
            Self::Retry { retry } => {
                let plan = Plan::load(&tx, retry.task_id)?
                    .context("manual backup selection no longer available")?;
                let task = plan.start(&tx, retry.count)?;
                super::retry(&tx, 0, 0, task, retry)?;
                (task, plan)
            }
        };
        let busy: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks t
             JOIN schedule_backup_results x ON x.task_id=t.id
             JOIN schedule_backup_results selected ON selected.task_id=?1 AND selected.website_id=x.website_id
               AND (x.website_id>0 OR (x.target=selected.target AND x.database_name=selected.database_name))
             WHERE t.status='running' AND x.task_id<>?1 AND x.status IN ('pending','running'))",
            [task],
            |r| r.get(0),
        )?;
        ensure!(!busy, "a selected object is already in a backup task");
        tx.commit()?;
        Ok((task, plan))
    }

    pub(crate) fn submit(self, state: AppState, actor: String, ip: String) -> Result<i64> {
        let (task, plan) = state.db.with_conn(|c| self.reserve(c))?;
        state.db.log_operation(
            "backup",
            plan.action(),
            &format!("#{task}"),
            &actor,
            &ip,
            "started",
        );
        tokio::spawn(async move {
            Job {
                state: &state,
                task,
                storage: plan.storage,
                sql: plan.source.is_some(),
                origin: Origin::Manual {
                    actor,
                    ip,
                    plan: Box::new(plan),
                },
            }
            .finish()
            .await;
        });
        Ok(task)
    }
}
