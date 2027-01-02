//! A named database can only be removed after a new local, restorable dump.
//! The backup worker owns the archive lock from selection through DROP.
use super::Profile;
use crate::backups::{self, BackupTask, jobs::append_stage};
use crate::databases::{Connection, application_database, bindings::Bindings, run_mysql, run_psql};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RemovalTarget {
    profile: String,
    expected: Connection,
    created_at: i64,
    database: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Removal {
    target: RemovalTarget,
    revision: String,
}

struct Review {
    revision: String,
    bindings: Bindings,
    sessions: u64,
    bytes: u64,
}

impl RemovalTarget {
    fn load(&self, state: &AppState) -> Result<Profile> {
        ensure!(
            self.profile.trim() == self.profile
                && !self.profile.is_empty()
                && application_database(&self.expected.engine, &self.database)
                && matches!(self.expected.engine.as_str(), "mysql" | "postgres"),
            "select a single application database"
        );
        let db = Profile::load(state, &self.profile, &self.database)?;
        ensure!(
            db.credentials.connection == self.expected
                && db.credentials.created_at == self.created_at,
            "database connection changed"
        );
        Ok(db)
    }

    async fn inspect(&self, state: &AppState, db: &Profile) -> Result<Review> {
        let name = &self.database;
        let settings = db.inspect().await?.context("database not found")?;
        let (sessions, bytes, server) = db.activity().await?;
        let revision = hex::encode(Sha256::digest(serde_json::to_vec(&(
            db.identity(),
            name,
            settings,
            server,
            &self.expected,
        ))?));
        let bindings = Bindings::for_database(&state.db, &self.expected, name)?;
        Ok(Review {
            revision,
            bindings,
            sessions,
            bytes,
        })
    }

    pub(crate) async fn review(&self, state: &AppState) -> Result<Value> {
        let db = self.load(state)?;
        let review = self.inspect(state, &db).await?;
        Ok(json!({
            "revision": review.revision, "sessions": review.sessions, "bytes": review.bytes,
            "sites": review.bindings.sites, "schedules": review.bindings.schedules
        }))
    }
}

impl Removal {
    /// Resolve from the locked website. The worker rechecks identity and
    /// dependencies after the site is gone and again after the safety dump.
    pub(crate) async fn from_website(
        state: &AppState,
        site: &crate::sites::apply::Site,
    ) -> Result<Self> {
        let binding = &site.spec["database"];
        let profile = binding["profile"]
            .as_str()
            .context("missing linked profile")?;
        let database = binding["name"]
            .as_str()
            .context("missing linked database")?;
        let credentials = crate::databases::load_profile(state, profile)?;
        let target = RemovalTarget {
            profile: profile.into(),
            database: database.into(),
            expected: credentials.connection,
            created_at: credentials.created_at,
        };
        let db = target.load(state)?;
        let mut review = target.inspect(state, &db).await?;
        ensure!(
            review.bindings.sites.remove(&site.primary_domain),
            "database binding changed"
        );
        review.bindings.ensure_unused()?;
        ensure!(review.sessions == 0, "database is still in use");
        Ok(Self {
            target,
            revision: review.revision,
        })
    }

    pub(in crate::backups) fn label(&self) -> Result<String> {
        ensure!(
            self.revision.len() == 64 && self.revision.bytes().all(|c| c.is_ascii_hexdigit()),
            "review the selected database before removal"
        );
        Ok(format!(
            "database · {} / {}",
            self.target.profile, self.target.database
        ))
    }

    async fn checked_profile(&self, state: &AppState) -> Result<Profile> {
        self.label()?;
        let db = self.target.load(state)?;
        let review = self.target.inspect(state, &db).await?;
        ensure!(
            review.revision == self.revision,
            "database changed, review again"
        );
        review.bindings.ensure_unused()?;
        ensure!(review.sessions == 0, "database is still in use");
        Ok(db)
    }

    pub(crate) async fn check(&self, state: &AppState) -> Result<()> {
        self.checked_profile(state).await.map(|_| ())
    }

    pub(in crate::backups) async fn execute(&self, state: &AppState, task: i64) -> Result<String> {
        let server = self.checked_profile(state).await?.reserve()?;
        let name = &self.target.database;
        let record = backups::create_locked(
            state,
            "database",
            &self.target.profile,
            0,
            name,
            Some(BackupTask::Single(task)),
            Some(backups::BackupSource::Database(server.clone())),
        )
        .await?;
        let id = record["id"]
            .as_i64()
            .context("missing database backup ID")?;
        append_stage(state, task, "safety", &id.to_string())?;
        let path = backups::resolve_record_file(
            state,
            "database",
            record["filename"]
                .as_str()
                .context("missing database backup filename")?,
        )?;
        let before = path.symlink_metadata()?;
        append_stage(state, task, "verifying", "")?;
        backups::copies::verify_local(
            &path,
            record["sha256"]
                .as_str()
                .context("missing backup checksum")?,
        )
        .await?;
        let copy = path.clone();
        tokio::task::spawn_blocking(move || super::validate_dump(&copy)).await??;

        // Hold the website and schedule locks only for the final check and
        // mutation. The large export above must not block unrelated site edits.
        let _sites = crate::sites::apply::lock().await;
        let _sql = crate::ops::lock_resource("database").await;
        let _schedules = crate::ops::lock_resource("schedules").await;
        let db = self.checked_profile(state).await?;
        ensure!(
            crate::ops::metadata_unchanged(&before, &path.symlink_metadata()?)?,
            "backup file changed during verification"
        );
        append_stage(state, task, "dropping", "")?;
        match db.engine() {
            "mysql" => run_mysql(&db.credentials, &format!("DROP DATABASE `{name}`;")).await?,
            "postgres" => run_psql(&db.credentials, &format!("DROP DATABASE \"{name}\";")).await?,
            _ => bail!("unsupported database engine"),
        };
        ensure!(
            db.inspect().await?.is_none(),
            "database still present after removal"
        );
        Ok(format!("[backup dropped] #{id}"))
    }
}
