//! Record database creation settings alongside named dumps. Re-evaluate the
//! selected target after the backup lock is acquired, before any mutation.
use super::Profile;
use crate::databases::creation::{self, Defaults, Existing};
use crate::databases::{Connection, application_database, run_mysql, run_psql};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct RestorePlan {
    pub website_id: Option<i64>,
    website_revision: Option<i64>,
    website_server: Option<String>,
    pub profile: String,
    pub database: String,
    pub sha256: String,
    connection: Connection,
    existing: Option<Existing>,
    archived: Option<Defaults>,
}

impl RestorePlan {
    pub(crate) async fn load(state: &AppState, id: i64) -> Result<Self> {
        let (profile, database, source, sha256, settings, site_id, link) = state.db.with_conn(|c| {
            c.query_row(
                "SELECT target_name,database_name,source_ref,sha256,database_defaults,website_id,website_database
                 FROM backup_records WHERE id=?1 AND ((scope='database' AND database_name<>'')
                    OR (scope='website' AND website_database IS NOT NULL))",
                [id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, Option<String>>(6)?,
                    ))
                },
            )
            .optional()?
            .context("single-database backup not found")
        })?;
        let (profile, database, db, website_id, website_revision) = if let Some(raw) = link {
            let link: crate::backups::website::Link = serde_json::from_str(&raw)?;
            let revision = link.check_restore(state, site_id)?;
            let db = Profile::load(state, &link.profile, &link.name)?;
            ensure!(
                db.credentials.connection == link.expected
                    && db.credentials.created_at == link.created_at,
                "linked connection changed"
            );
            (link.profile, link.name, db, Some(site_id), Some(revision))
        } else {
            let db = Profile::load(state, &profile, &database)?;
            ensure!(
                db.identity() == source,
                "cannot verify original database profile"
            );
            (profile, database, db, None, None)
        };
        let archived = settings.as_deref().map(serde_json::from_str).transpose()?;
        let existing = db.inspect().await?;
        let website_server = if website_id.is_some() && existing.is_some() {
            let (sessions, _, server) = db.activity().await?;
            ensure!(
                sessions == 0,
                "close sessions on the linked database before restoring"
            );
            Some(hex::encode(Sha256::digest(server.as_bytes())))
        } else {
            None
        };
        if existing.is_none() {
            ensure!(
                application_database(db.engine(), &database),
                "cannot recreate a system database"
            );
        }
        Ok(Self {
            website_id,
            website_revision,
            website_server,
            profile,
            database,
            sha256,
            connection: db.credentials.connection,
            existing,
            archived,
        })
    }

    pub(crate) fn recreate(&self) -> bool {
        self.existing.is_none()
    }
}

impl Profile {
    pub(in crate::backups) async fn activity(&self) -> Result<(u64, u64, String)> {
        let name = &self.database;
        ensure!(!name.is_empty(), "select a single database");
        // Do not force disconnections. MySQL can expose only the sessions
        // visible to this login, so maintenance mode remains the operator's job.
        let row = match self.engine() {
            "mysql" => run_mysql(&self.credentials, &format!(
                "SELECT (SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE DB='{name}' AND ID<>CONNECTION_ID()),
                    COALESCE(SUM(DATA_LENGTH+INDEX_LENGTH),0),HEX(@@hostname),@@port,@@server_id
                 FROM information_schema.TABLES WHERE HEX(TABLE_SCHEMA)=HEX('{name}');"
            )).await?,
            "postgres" => run_psql(&self.credentials, &format!(
                "SELECT (SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE datid=d.oid),
                    pg_catalog.pg_database_size(d.oid),d.oid
                 FROM pg_catalog.pg_database d WHERE d.datname='{name}' AND d.datallowconn AND NOT d.datistemplate;"
            )).await?,
            _ => bail!("unsupported database engine"),
        };
        let mut fields = row.trim_end().splitn(3, '\t');
        let sessions = fields.next().context("missing session count")?.parse()?;
        let bytes = fields.next().context("missing database size")?.parse()?;
        let server = fields.next().context("cannot verify the database server")?;
        Ok((sessions, bytes, server.to_owned()))
    }

    pub(in crate::backups) async fn inspect(&self) -> Result<Option<Existing>> {
        let query = format!("{};", creation::lookup(self.engine(), &self.database)?);
        let bytes = if self.engine() == "mysql" {
            hex::decode(run_mysql(&self.credentials, &query).await?.trim_end())?
        } else {
            run_psql(&self.credentials, &query).await?.into_bytes()
        };
        if bytes.is_empty() {
            return Ok(None);
        }
        Ok(Some(
            serde_json::from_slice(&bytes).context("invalid database settings")?,
        ))
    }

    pub(in crate::backups) async fn backup_defaults(&self) -> Result<Option<String>> {
        if self.database.is_empty() {
            return Ok(None);
        }
        let current = self
            .inspect()
            .await?
            .context("database is missing or inaccessible")?;
        Ok(Some(serde_json::to_string(&current.defaults)?))
    }

    pub(in crate::backups) async fn recreate(&self, plan: &RestorePlan) -> Result<()> {
        let name = &self.database;
        ensure!(
            plan.recreate()
                && &plan.database == name
                && plan.connection == self.credentials.connection
                && application_database(self.engine(), name),
            "database target changed"
        );
        // No IF NOT EXISTS: losing a race to another creator must abort the import.
        // Keep any newly created database after a failure so its state can be inspected.
        let sql = creation::statement(self.engine(), name, plan.archived.as_ref())?;
        if self.engine() == "mysql" {
            run_mysql(&self.credentials, &sql).await?;
        } else {
            run_psql(&self.credentials, &sql).await?;
        }
        Ok(())
    }

    pub(in crate::backups) async fn verify_created(&self, plan: &RestorePlan) -> Result<()> {
        let current = self
            .inspect()
            .await?
            .context("database not visible after creation")?;
        ensure!(
            plan.archived
                .as_ref()
                .is_none_or(|original| *original == current.defaults),
            "database defaults changed; import stopped before writing data"
        );
        Ok(())
    }
}
