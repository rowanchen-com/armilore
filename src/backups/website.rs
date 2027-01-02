//! A website and its selected database travel as one checksummed archive.
//! The manifest does not contain the panel’s connection profile or credentials.
use super::{
    BackupSource, BackupTask,
    archive::{self, Parts, PreparedDirectory, member},
    database::{Profile, Reservation, VerifiedDump, validate_dump},
    jobs::append_stage,
    snapshots,
    source::Source,
};
use crate::{
    databases::{Connection, application_database, bindings, validate_database},
    ops,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::{sync::OwnedMutexGuard, task::spawn_blocking};

const FILES: &str = "files.tar.gz";
const SQL: &str = "database.sql.gz";
const MANIFEST: &str = "manifest.json";

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Link {
    pub profile: String,
    pub name: String,
    pub expected: Connection,
    pub created_at: i64,
}

impl Link {
    /// Capture the non-secret endpoint together with the binding. Only an absent
    /// binding means files alone. A dangling reference must fail this site.
    pub(crate) fn current(c: &rusqlite::Connection, site: i64) -> Result<Option<Self>> {
        let mut stmt=c.prepare_cached(
            "SELECT coalesce(json_type(w.spec_json,'$.database'),'null')='null' AS unbound,
                    json_extract(w.spec_json,'$.database.name'),p.name,p.engine,p.host,p.port,p.username,p.created_at
             FROM websites w LEFT JOIN database_profiles p
               ON p.name=json_extract(w.spec_json,'$.database.profile')
             WHERE w.id=?1 AND w.site_type IN ('static','php')")?;
        let mut rows = stmt.query([site])?;
        let row = rows
            .next()?
            .context("website or document root no longer available")?;
        if row.get::<_, bool>(0)? {
            return Ok(None);
        }
        let name = row
            .get::<_, Option<String>>(1)?
            .context("missing linked database name")?;
        let profile = row
            .get::<_, Option<String>>(2)?
            .context("linked database profile unavailable")?;
        let expected = Connection {
            engine: row.get(3)?,
            host: row.get(4)?,
            port: row.get(5)?,
            username: row.get(6)?,
        };
        validate_database(&expected.engine, &name)?;
        ensure!(
            application_database(&expected.engine, &name),
            "select a single application database"
        );
        Ok(Some(Self {
            profile,
            name,
            expected,
            created_at: row.get(7)?,
        }))
    }

    pub(crate) fn check(&self, c: &rusqlite::Connection, site: i64) -> Result<()> {
        ensure!(
            Self::current(c, site)?.as_ref() == Some(self),
            "website database binding changed, select it again"
        );
        Ok(())
    }

    pub(super) fn check_restore(&self, state: &AppState, id: i64) -> Result<i64> {
        state.db.with_conn(|c| self.check(c, id))?;
        let site = crate::sites::apply::fetch_site(state, id)?.context("website missing")?;
        ensure!(
            !site.enabled || site.in_maintenance(),
            "disable the website or enable maintenance before restoring files and database"
        );
        let links = bindings::Bindings::for_database(&state.db, &self.expected, &self.name)?;
        ensure!(
            links.sites.iter().all(|name| name == &site.primary_domain),
            "another website uses this database, restore cancelled"
        );
        Ok(site.revision)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: u8,
    engine: String,
    database: String,
    defaults: serde_json::Value,
    files_sha256: String,
    sql_sha256: String,
}

#[derive(Clone)]
pub(super) struct Bundle {
    pub source: Arc<Source>,
    server: Arc<Reservation>,
    pub binding: Arc<Link>,
    _apps: Arc<Vec<OwnedMutexGuard<()>>>,
}

impl Bundle {
    pub fn pin(state: &AppState, source: Arc<Source>, link: &Link) -> Result<Self> {
        let _profiles =
            ops::try_lock_resource("database").context("database operation in progress")?;
        state.db.with_conn(|c| link.check(c, source.website_id))?;
        let server = Profile::load(state, &link.profile, &link.name)?.reserve()?;
        let mut apps = Vec::new();
        for package in bindings::local_packages(&state.db, &link.expected)? {
            apps.push(
                ops::try_lock_resource(&format!("app:{package}"))
                    .context("database application is busy")?,
            );
        }
        Ok(Self {
            source,
            server,
            binding: Arc::new(link.clone()),
            _apps: Arc::new(apps),
        })
    }

    pub async fn archive(
        &self,
        state: &AppState,
        dst: &Path,
        owner: Option<BackupTask>,
    ) -> Result<String> {
        let progress = owner.map(BackupTask::id);
        let task = owner.and_then(BackupTask::process);
        let link = self.binding.clone();
        let db = &self.server.profile;
        let before = db.inspect().await?.context("linked database is missing")?;
        let defaults = serde_json::to_string(&before.defaults)?;
        let parts = Parts::create(dst)?;
        let file = parts.0.join(FILES);
        let sql = parts.0.join(SQL);
        if let Some(id) = progress {
            append_stage(state, id, "site_files", "")?;
        }
        let source = self.source.clone();
        let archive = file.clone();
        spawn_blocking(move || {
            // Only a pre-restore safety copy may represent a missing document root.
            if owner.is_none() && !source.path.try_exists()? {
                let empty = Parts::create(&archive)?;
                let root = empty
                    .0
                    .join(source.path.file_name().context("missing site root")?);
                fs::create_dir(&root)?;
                archive::archive_directory(&root, &archive, None)
            } else {
                ensure!(
                    source.path.symlink_metadata()?.is_dir(),
                    "invalid website root"
                );
                archive::archive_directory(&source.path, &archive, task)
            }
        })
        .await??;
        if let Some(id) = progress {
            append_stage(state, id, "site_sql", &link.name)?;
        }
        self.server.clone().dump(sql.clone(), task).await?;
        ensure!(
            db.inspect().await?.as_ref() == Some(&before),
            "database changed during website backup"
        );
        state
            .db
            .with_conn(|c| link.check(c, self.source.website_id))?;
        if let Some(id) = progress {
            append_stage(state, id, "site_pack", "")?;
        }
        let out = dst.to_owned();
        spawn_blocking(move || -> Result<()> {
            validate_dump(&sql)?;
            let manifest = Manifest {
                format: 1,
                engine: link.expected.engine.clone(),
                database: link.name.clone(),
                defaults: serde_json::to_value(&before.defaults)?,
                files_sha256: snapshots::digest(&file)?,
                sql_sha256: snapshots::digest(&sql)?,
            };
            fs::write(
                parts.0.join(MANIFEST),
                serde_json::to_vec_pretty(&manifest)?,
            )?;
            let result = archive::archive_contents(&parts.0, &out, task, "");
            drop(parts);
            result
        })
        .await??;
        Ok(defaults)
    }
}

struct Prepared {
    parts: PreparedDirectory,
    files: PreparedDirectory,
    sql: VerifiedDump,
}
impl Prepared {
    fn unpack(path: &Path, target: &Path, link: &Link, defaults: &str) -> Result<Self> {
        let parts = archive::unpack_contents(path, target)?;
        let dir = parts.staged_path();
        let meta = member(dir, MANIFEST)?;
        ensure!(
            meta.metadata()?.len() <= 65536 && fs::read_dir(dir)?.count() == 3,
            "unexpected website archive layout"
        );
        let manifest: Manifest = serde_json::from_slice(&crate::ops::reader::bytes(meta)?)?;
        let file = member(dir, FILES)?;
        let sql = member(dir, SQL)?;
        ensure!(
            manifest.format == 1
                && manifest.engine == link.expected.engine
                && manifest.database == link.name
                && manifest.defaults == serde_json::from_str::<serde_json::Value>(defaults)?
                && snapshots::digest(&file)? == manifest.files_sha256,
            "website archive components do not match the backup record"
        );
        let sql = VerifiedDump::open(&sql, &manifest.sql_sha256)?;
        let files = archive::unpack_directory(&file, target)?;
        Ok(Self { parts, files, sql })
    }

    fn install(
        self,
        pair: Bundle,
        before: Option<fs::Metadata>,
        command: std::process::Command,
    ) -> Result<()> {
        let Self { parts, files, sql } = self;
        let result = files.install(&pair.source.path, before.as_ref(), || {
            sql.restore(command)
                .context("linked database import failed, inspect the safety copy")
        });
        drop(parts);
        result
    }
}

pub(super) struct Recovery<'a> {
    pub record: i64,
    pub name: &'a str,
    pub archive: PathBuf,
    pub defaults: &'a str,
    pub reviewed: &'a super::RestorePlan,
}

impl Recovery<'_> {
    async fn verify(&self, state: &AppState) -> Result<()> {
        ensure!(
            &super::RestorePlan::load(state, self.record).await? == self.reviewed,
            "website or database changed since confirmation"
        );
        Ok(())
    }

    pub async fn restore(
        &self,
        state: &AppState,
        pair: Bundle,
        start: &mut (impl FnMut(i64) -> Result<()> + Send),
        report: &(impl Fn(&str, &str) + Sync),
    ) -> Result<()> {
        self.verify(state).await?;
        let target = pair.source.path.clone();
        let link = pair.binding.clone();
        let archive = self.archive.clone();
        let defaults = self.defaults.to_owned();
        report("unpacking", "");
        let prepared =
            spawn_blocking(move || Prepared::unpack(&archive, &target, &link, &defaults)).await??;
        let before = match pair.source.path.symlink_metadata() {
            Ok(meta) => {
                ensure!(meta.is_dir(), "website directory changed");
                Some(meta)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        // Back up both live components together. A missing database has no
        // prior contents. In that case retain a files-only safety copy.
        let recreate = self.reviewed.recreate();
        let safety = if before.is_some() || !recreate {
            report("safeguard", "");
            let input = if recreate {
                BackupSource::Managed(pair.source.clone())
            } else {
                BackupSource::Website(pair.clone())
            };
            let saved =
                super::create_locked(state, "website", self.name, 0, "", None, Some(input)).await?;
            super::restore::verify_safety(state, "website", &saved).await?
        } else {
            0
        };
        self.verify(state).await?;
        let command = pair.server.profile.restore_command().await?;
        start(safety)?;
        let db = &pair.server.profile;
        if recreate {
            report("recreating", &self.reviewed.database);
            db.recreate(self.reviewed).await?;
            db.verify_created(self.reviewed)
                .await
                .context("database retained for inspection")?;
            ensure!(db.activity().await?.0 == 0, "new database already in use");
            report("recreated", &self.reviewed.database);
        }
        report("site_apply", &self.reviewed.database);
        spawn_blocking(move || prepared.install(pair, before, command)).await?
    }
}
