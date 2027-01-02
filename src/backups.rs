//! Full-object backup & restore engine: creates SHA-256 verified backups for panel
//! databases, websites, SQL databases (constant-memory streaming `.sql.gz`), and installed
//! apps, Compose projects and selected directories, with optional remote upload to S3 / OSS / COS / R2 / WebDAV / SFTP and verified
//! one-click restore with pre-restore rollback protection.

pub(crate) mod app_import;
mod app_settings;
mod archive;
pub(crate) mod compose;
mod copies;
mod database;
pub(crate) mod directory;
mod project;
pub(crate) use database::{Removal, RemovalTarget, RestorePlan, batch as sql_batch, import};
pub(crate) mod jobs;
pub(crate) mod offline;
pub(crate) mod restore;
use restore::restore_backup;
mod panel_files;
pub(crate) mod retention;
pub(crate) mod snapshots;
mod source;
pub(crate) mod upload;
pub(crate) mod website;

use crate::state::AppState;
use crate::storage::{self, StorageTarget};
use anyhow::{Context, Result, bail, ensure};
use database::Profile;
use jiff::Timestamp;
use rusqlite::params;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::{fs, io::Read};

// Always drain the error pipe, retaining only a bounded diagnostic tail.
fn drain_errors(mut stream: std::process::ChildStderr) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buf = [0; 4096];
        let mut tail = Vec::new();
        while let Ok(n) = stream.read(&mut buf) {
            if n == 0 {
                break;
            }
            tail.extend_from_slice(&buf[..n]);
            if tail.len() > 8192 {
                tail.drain(..tail.len() - 8192);
            }
        }
        String::from_utf8_lossy(&tail).trim().to_owned()
    })
}

fn safe_slug(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    let cleaned = cleaned.replace('.', "_");
    if cleaned.is_empty() {
        "target".into()
    } else {
        cleaned
    }
}

/// Creates a verified local backup artifact for the selected scope
/// and optionally uploads it to `storage_id` (S3/OSS/COS/R2/WebDAV/SFTP), logging in `backup_records`.
pub(crate) async fn create_backup(
    state: &AppState,
    scope: &str,
    target_name: &str,
    storage_id: i64,
    database: &str,
    task: Option<BackupTask>,
) -> Result<Value> {
    create_locked(state, scope, target_name, storage_id, database, task, None).await
}

/// A backup set owns cancellation across archives. A single task is owned by its archive process.
#[derive(Clone, Copy)]
pub(crate) enum BackupTask {
    Single(i64),
    Batch {
        task_id: i64,
        item_id: i64,
        revision: i64,
    },
}

impl BackupTask {
    fn process(self) -> Option<i64> {
        match self {
            Self::Single(id) => Some(id),
            Self::Batch { .. } => None,
        }
    }

    fn id(self) -> i64 {
        match self {
            Self::Single(id) | Self::Batch { task_id: id, .. } => id,
        }
    }
}

/// Review against the installed manifest, independent of catalog updates.
pub(crate) async fn project_plan(
    state: &AppState,
    id: i64,
    name: &str,
) -> Result<crate::catalog::project_backup::Plan> {
    let source = source::lock(state, "app", name).await?;
    ensure!(
        id > 0 && source.install_id() == id,
        "select the original application"
    );
    crate::catalog::project_backup::independent(state, id).await
}

pub(crate) async fn backup_app(
    state: &AppState,
    name: &str,
    install_id: i64,
    expected: Option<(&str, &std::path::Path)>,
    revision: &str,
    storage_id: i64,
    task: BackupTask,
) -> Result<Value> {
    let source = source::lock(state, "app", name).await?;
    ensure!(
        install_id > 0
            && source.install_id() == install_id
            && expected
                .is_none_or(|(version, root)| version == source.app_version()
                    && root == source.path.as_path()),
        "application changed; select the backup target again"
    );
    let input = if revision.is_empty() {
        BackupSource::Managed(source)
    } else {
        let plan = crate::catalog::project_backup::independent(state, install_id).await?;
        let reviewed = if expected.is_some() {
            &plan.revision
        } else {
            &plan.project_revision
        };
        ensure!(
            reviewed == revision,
            "project, image or mounts changed, review the backup scope again"
        );
        BackupSource::Project(source, Box::new(plan))
    };
    create_locked(state, "app", name, storage_id, "", Some(task), Some(input)).await
}

/// Object archives may be on a separate mount from panel snapshots.
pub(crate) fn object_dir(state: &AppState) -> PathBuf {
    state.layout.backup_dir.join("objects")
}

fn prepare_objects(state: &AppState) -> Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let dir = object_dir(state);
    fs::create_dir_all(&dir)?;
    ensure!(dir.symlink_metadata()?.is_dir(), "invalid backup directory");
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    Ok(dir)
}

pub(crate) fn check_project_source(
    state: &AppState,
    cfg: &crate::catalog::InstalledAppConfig,
) -> Result<()> {
    source::locked_container(state, cfg, None).map(|_| ())
}

/// Stopped Compose project, under the catalog runner's deployment locks.
/// A normal app record makes the copy visible in Backups and links it to its task.
pub(crate) async fn backup_before_upgrade(
    state: &AppState,
    cfg: &crate::catalog::InstalledAppConfig,
    task_id: i64,
    receipt: crate::catalog::project_backup::Receipt,
) -> Result<i64> {
    let source = source::locked_container(state, cfg, Some(receipt))?;
    let record = create_locked(
        state,
        "app",
        &cfg.instance_name,
        0,
        "",
        Some(BackupTask::Single(task_id)),
        Some(BackupSource::Managed(source)),
    )
    .await?;
    record["id"]
        .as_i64()
        .context("missing application backup record")
}

/// Check the data copy before swapping an image for a stopped restore. The
/// task link keeps deletion and retention from removing the file mid-rollback.
pub(crate) async fn bind_upgrade_archive(
    state: &AppState,
    record: i64,
    install: i64,
    task: i64,
) -> Result<()> {
    let _backup = crate::ops::try_lock_resource("backup").context("another backup is running")?;
    let (filename, digest) = state.db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let pair = tx
            .query_row(
                "SELECT filename,sha256 FROM backup_records WHERE id=?1 AND install_id=?2
             AND scope='app' AND status='success' AND app_settings IS NOT NULL",
                params![record, install],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .context("upgrade backup unavailable")?;
        tx.execute(
            "INSERT INTO backup_task_records(task_id,record_id) VALUES(?1,?2)",
            params![task, record],
        )?;
        tx.commit()?;
        Ok(pair)
    })?;
    jobs::append_stage(state, task, "verifying", &format!("#{record}"))?;
    let path = resolve_record_file(state, "app", &filename)?;
    let actual = tokio::task::spawn_blocking(move || snapshots::digest(&path)).await??;
    ensure!(
        actual == digest,
        "upgrade backup checksum mismatch; rollback cancelled"
    );
    Ok(())
}

pub(crate) async fn backup_website(
    state: &AppState,
    domain: &str,
    website_id: i64,
    expected_root: Option<&std::path::Path>,
    linked: Option<&website::Link>,
    storage_id: i64,
    task: Option<BackupTask>,
) -> Result<Value> {
    let domain = crate::sites::nginx::normalize_site_domain(domain)?;
    let source = source::lock(state, "website", &domain).await?;
    if let Some(BackupTask::Batch { revision, .. }) = task {
        // The website lock stays with the archive worker. Changing the group or
        // directory while this job waited must not silently change what we upload.
        let current: i64 = state.db.with_conn(|c| {
            Ok(c.query_row(
                "SELECT revision FROM websites WHERE id=?1",
                [source.website_id],
                |r| r.get(0),
            )?)
        })?;
        ensure!(
            current == revision,
            "website changed after the backup was queued"
        );
    }
    ensure!(
        website_id > 0
            && source.website_id == website_id
            && expected_root.is_none_or(|root| root == source.path.as_path()),
        "website selection changed; refresh before backing up"
    );
    let input = match linked {
        Some(link) => BackupSource::Website(website::Bundle::pin(state, source, link)?),
        None => BackupSource::Managed(source),
    };
    create_locked(state, "website", &domain, storage_id, "", task, Some(input)).await
}

pub(crate) async fn backup_database_item(
    state: &AppState,
    target: &str,
    storage_id: i64,
    database: &str,
    owner: Option<BackupTask>,
    source: Option<&sql_batch::Source>,
) -> Result<Value> {
    if let Some(source @ sql_batch::Source::Instance { .. }) = source {
        ensure!(source.label() == target, "database instance changed");
        create_locked(
            state,
            "instance_database",
            target,
            storage_id,
            database,
            owner,
            Some(BackupSource::Instance(
                source,
                std::sync::Arc::new(source.pin(state).await?),
            )),
        )
        .await
    } else {
        create_backup(state, "database", target, storage_id, database, owner).await
    }
}

enum BackupSource<'a> {
    Instance(
        &'a sql_batch::Source,
        std::sync::Arc<crate::databases::target::Pinned>,
    ),
    Website(website::Bundle),
    Database(std::sync::Arc<database::Reservation>),
    Managed(std::sync::Arc<source::Source>),
    Project(
        std::sync::Arc<source::Source>,
        Box<crate::catalog::project_backup::Plan>,
    ),
    Directory(directory::Selection),
    Compose {
        revision: String,
        scheduled: bool,
    },
}

async fn create_locked(
    state: &AppState,
    scope: &str,
    target_name: &str,
    storage_id: i64,
    database: &str,
    owner: Option<BackupTask>,
    input: Option<BackupSource<'_>>,
) -> Result<Value> {
    ensure!(
        matches!(scope, "database" | "instance_database") || database.is_empty(),
        "database name on non-SQL backup"
    );
    ensure!(
        !matches!(scope, "database" | "instance_database")
            || !matches!(owner, Some(BackupTask::Batch { .. }))
            || !database.is_empty(),
        "a database set cannot trigger a whole-instance dump"
    );
    let task = owner.and_then(BackupTask::process);
    let ts = format!(
        "{}-{}",
        Timestamp::now().strftime("%Y%m%d-%H%M%S"),
        uuid::Uuid::new_v4().simple()
    );
    ensure!(storage_id >= 0, "invalid storage id");
    let remote = if storage_id > 0 {
        Some(storage::targets::load(&state.db, storage_id)?)
    } else {
        None
    };
    let mut compose_review = None;
    let mut reserved = None;
    let mut instance_source = None;
    let mut bundle = None;
    let (locked, selection, plan) = match input {
        Some(BackupSource::Instance(source, pin)) => {
            ensure!(
                scope == "instance_database",
                "unexpected SQL container source"
            );
            instance_source = Some((source, pin));
            (None, None, None)
        }
        Some(BackupSource::Database(server)) => {
            ensure!(scope == "database", "unexpected SQL backup source");
            reserved = Some(server);
            (None, None, None)
        }
        Some(BackupSource::Compose {
            revision,
            scheduled,
        }) => {
            compose_review = Some((revision, scheduled));
            (None, None, None)
        }
        Some(BackupSource::Website(pair)) => {
            ensure!(scope == "website", "unexpected website bundle");
            bundle = Some(pair);
            (None, None, None)
        }
        Some(BackupSource::Managed(source)) => (Some(source), None, None),
        Some(BackupSource::Project(source, plan)) => (Some(source), None, Some(plan)),
        Some(BackupSource::Directory(selection)) => (None, Some(selection), None),
        None => (None, None, None),
    };
    let project_copy = plan.is_some() || locked.as_ref().is_some_and(|s| s.project.is_some());
    let mut project_revision = plan
        .as_ref()
        .map(|p| p.project_revision.clone())
        .unwrap_or_default();
    let mut resume_error = None;
    let mut directory_excludes = String::new();
    let mut directory_identity = String::new();
    let mut source_ref = String::new();
    let mut database_defaults = None;
    let mut instance_inventory = None;
    let mut website_id = 0;
    let mut website_database = None;
    let mut install_id = 0;
    let mut app_version = String::new();
    let mut app_settings = None;
    let out_dir = prepare_objects(state)?;

    let (local_path, filename, label): (PathBuf, String, String) = match scope {
        "instance_database" => {
            let (source, pin) = instance_source.context("missing installed database instance")?;
            let sql_batch::Source::Instance {
                instance,
                version,
                name,
                ..
            } = source
            else {
                bail!("expected a SQL container");
            };
            install_id = *instance;
            app_version.clone_from(version);
            source_ref = serde_json::to_string(source)?;
            let filename = format!(
                "instance-db-{}-{}-{}-{ts}.sql.gz",
                source.engine(),
                safe_slug(name),
                safe_slug(database)
            );
            let path = out_dir.join(&filename);
            let exported = source.export(pin, database, path.clone(), task).await?;
            database_defaults = Some(exported.defaults);
            instance_inventory = Some(exported.inventory);
            (path, filename, name.clone())
        }
        "panel" => {
            let snap = snapshots::backup(state.clone(), 0, 0).await?;
            let path = state.layout.backup_dir.join(&snap);
            (path, snap, "panel".into())
        }
        "directory" => {
            let leaf = std::path::Path::new(target_name)
                .file_name()
                .and_then(|n| n.to_str())
                .context("invalid directory name")?;
            let filename = format!("directory-{}-{ts}.tar.gz", safe_slug(leaf));
            let path = out_dir.join(&filename);
            let (worker, src, output) = (state.clone(), target_name.to_owned(), path.clone());
            let selection = selection.context("directory selection required")?;
            directory_excludes = selection.rules.clone();
            directory_identity = selection.identity.clone();
            tokio::task::spawn_blocking(move || {
                directory::backup(&worker, &src, &output, task, &selection)
            })
            .await??;
            source_ref = target_name.to_owned();
            (path, filename, target_name.to_owned())
        }
        "compose" => {
            let (revision, scheduled) = compose_review.context("Compose selection required")?;
            let file = format!("compose-{}-{ts}.tar.gz", safe_slug(target_name));
            let path = out_dir.join(&file);
            let copied = compose::copy(
                state,
                target_name,
                &path,
                task.context("missing backup task")?,
                &revision,
                scheduled,
            )
            .await?;
            project_revision = copied.policy;
            source_ref = copied.directory;
            resume_error = copied.resume_error;
            (path, file, target_name.to_owned())
        }
        "website" if bundle.is_some() => {
            let pair = bundle.context("website bundle missing")?;
            website_id = pair.source.website_id;
            source_ref = pair.source.path.to_string_lossy().into_owned();
            let filename = format!("website-{}-full-{ts}.tar.gz", safe_slug(target_name));
            let dst = out_dir.join(&filename);
            database_defaults = Some(pair.archive(state, &dst, owner).await?);
            website_database = Some(serde_json::to_string(pair.binding.as_ref())?);
            (dst, filename, target_name.to_owned())
        }
        "website" | "app" => {
            let source =
                locked.context("a selected website or application instance is required")?;
            website_id = source.website_id;
            install_id = source.install_id();
            app_version = source.app_version().to_owned();
            source_ref = source.path.to_string_lossy().into_owned();
            let fname = format!("{scope}-{}-{ts}.tar.gz", safe_slug(target_name));
            let dst = out_dir.join(&fname);
            (app_settings, resume_error) =
                project::copy(state, source, target_name, &dst, task, plan).await?;
            (dst, fname, target_name.to_string())
        }
        "database" => {
            let server = match reserved {
                Some(server) => server,
                None => Profile::load(state, target_name, database)?.reserve()?,
            };
            let db = &server.profile;
            source_ref = db.identity();
            database_defaults = db.backup_defaults().await?;
            let slug = safe_slug(target_name);
            let suffix = if database.is_empty() {
                String::new()
            } else {
                format!("-{}", safe_slug(database))
            };
            let filename = format!("db-{}-{slug}{suffix}-{ts}.sql.gz", db.engine());
            let dst = out_dir.join(&filename);
            server.dump(dst.clone(), task).await?;
            (dst, filename, target_name.trim().to_owned())
        }
        other => bail!("unsupported backup scope: {other}"),
    };

    if project_copy && let Some(task) = task {
        let _ = jobs::append_stage(state, task, "verifying", "");
    }
    let size = fs::symlink_metadata(&local_path)?.len() as i64;
    let file = local_path.clone();
    let sha = tokio::task::spawn_blocking(move || snapshots::digest(&file)).await??;

    let now = Timestamp::now().as_second();
    let initial = if remote.is_some() {
        "uploading"
    } else {
        "success"
    };
    let id=state.db.with_conn(|c|{
        let tx = c.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO backup_records(scope,target_name,storage_id,filename,remote_path,size,sha256,status,error,created_at,source_ref,database_name,website_id,database_defaults,install_id,app_version,app_settings,directory_excludes,directory_identity,project_revision,resume_failed,website_database,instance_inventory)
             VALUES(?1,?2,?3,?4,'',?5,?6,?7,'',?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)",
            params![scope,label,storage_id,filename,size,sha,initial,now,source_ref,database,website_id,database_defaults,install_id,app_version,app_settings,directory_excludes,directory_identity,project_revision,resume_error.is_some(),website_database,instance_inventory],
        )?;
        let id=tx.last_insert_rowid();
        if let Some(task_id) = owner.map(BackupTask::id) {
            // Retried uploads join retention on the next successful run. Partial records
            // are always excluded, and one-off copies have no matching schedule run.
            tx.execute("UPDATE backup_records SET schedule_id=coalesce((
                         SELECT s.id FROM schedules s JOIN schedule_runs r ON r.schedule_id=s.id
                         WHERE r.task_id=?2 AND r.schedule_revision=s.revision AND s.enabled=1
                           AND s.action='object_backup' AND s.storage_id=?3),0)
                       WHERE id=?1",
                       params![id, task_id, storage_id])?;
            tx.execute("INSERT INTO backup_mirrors(record_id,target_id)
                       SELECT ?1,m.target_id FROM schedule_mirrors m JOIN schedule_runs r ON r.schedule_id=m.schedule_id
                       JOIN schedules s ON s.id=r.schedule_id AND s.revision=r.schedule_revision
                       WHERE r.task_id=?2 AND s.storage_id=?3 AND s.action='object_backup'",
                       params![id,task_id,storage_id])?;
        }
        if let Some(BackupTask::Single(task_id)) = owner {
            tx.execute(
                "INSERT INTO backup_task_records(task_id,record_id) VALUES(?1,?2)",
                params![task_id,id],
            )?;
        }
        // A restart during upload must not turn a retained local archive into a retry candidate.
        if let Some(BackupTask::Batch{task_id,item_id,..}) = owner {
            ensure!(tx.execute("UPDATE schedule_backup_results SET record_id=?1
                WHERE task_id=?2 AND id=?3 AND website_id=?4 AND target=?5 AND database_name=?6 AND website_database IS ?7
                  AND status='running' AND record_id IS NULL",
                params![id,task_id,item_id,website_id,label,database,website_database])?==1, "backup run changed");
        }
        tx.commit()?;
        Ok(id)
    })?;
    let (remote_path, status, err_msg) = match remote {
        Some(target) => upload::send(state, id, &target, &local_path, &filename, &sha).await?,
        None => (String::new(), "success", String::new()),
    };

    Ok(json!({
        "id": id,
        "scope": scope,
        "target_name": label,
        "database_name":database,
        "filename": filename,
        "remote_path": remote_path,
        "size": size,
        "sha256": sha,
        "status": status,
        "error": err_msg,
        "resume_error":resume_error,
        "created_at": now
    }))
}

/// Resolves the local file path of a `backup_records` entry for download or restore.
pub fn resolve_record_file(state: &AppState, scope: &str, filename: &str) -> Result<PathBuf> {
    let path = record_path(state, scope, filename)?;
    ensure!(
        path.symlink_metadata()?.is_file(),
        "local backup file not found: {filename}"
    );
    Ok(path)
}
pub(crate) fn record_path(state: &AppState, scope: &str, filename: &str) -> Result<PathBuf> {
    ensure!(
        !filename.is_empty()
            && filename.len() <= 255
            && !filename.starts_with('.')
            && filename
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && (scope != "panel" || snapshots::valid_name(filename))
            && (scope != "instance_database"
                || (filename.starts_with("instance-db-") && filename.ends_with(".sql.gz")))
            && !filename.contains('/')
            && !filename.contains('\\')
            && !filename.contains(".."),
        "invalid backup filename"
    );
    let path = if scope == "panel" {
        state.layout.backup_dir.join(filename)
    } else {
        object_dir(state).join(filename)
    };
    ensure!(
        !path.parent().is_some_and(|dir| dir.is_symlink()),
        "invalid backup folder"
    );
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::telemetry::TelemetryService;
    use std::sync::{Arc, RwLock};

    #[tokio::test]
    async fn website_backup_and_verified_restore_roundtrip() {
        let root =
            std::env::temp_dir().join(format!("armilore-bktest-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(&layout, db),
            listen_addr: ([127, 0, 0, 1], 18080).into(),
            panel_tls: None,
        };

        state.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO websites(name,primary_domain,provider,created_at,updated_at) VALUES (?1,?1,'openresty',1,1)",
                ["demo.example.com"],
            )?;
            Ok(())
        }).unwrap();
        let site_dir = layout.sites_dir.join("demo.example.com");
        fs::create_dir_all(&site_dir).unwrap();
        fs::write(site_dir.join("index.html"), "<h1>original-v1</h1>").unwrap();

        let rec = backup_website(&state, "demo.example.com", 1, None, None, 0, None)
            .await
            .unwrap();
        let rec_id = rec["id"].as_i64().unwrap();
        assert_eq!(rec["status"], "success");

        // Mutate live site content, then restore from verified archive
        fs::write(site_dir.join("index.html"), "<h1>corrupted</h1>").unwrap();
        restore_backup(
            &state,
            rec_id,
            "demo.example.com",
            None,
            Default::default(),
            None,
            |_, _| {},
        )
        .await
        .unwrap();
        let safety_id = state
            .db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT safety_id FROM backup_records WHERE id=?1 AND restore_state='restored'",
                    [rec_id],
                    |row| row.get::<_, i64>(0),
                )?)
            })
            .unwrap();
        assert!(safety_id > 0);
        assert_eq!(
            fs::read_to_string(site_dir.join("index.html")).unwrap(),
            "<h1>original-v1</h1>"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn scheduled_retention_prunes_only_excess_unprotected_scheduled_copies() {
        let root =
            std::env::temp_dir().join(format!("armilore-bkret-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(&layout, db.clone()),
            listen_addr: ([127, 0, 0, 1], 18080).into(),
            panel_tls: None,
        };

        state.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO websites(name,primary_domain,provider,created_at,updated_at) VALUES (?1,?1,'openresty',1,1)",
                ["ret.example.com"],
            )?;
            Ok(())
        }).unwrap();
        let site_dir = layout.sites_dir.join("ret.example.com");
        fs::create_dir_all(&site_dir).unwrap();
        fs::write(site_dir.join("index.html"), "hello").unwrap();

        db.with_conn(|c| {
            c.execute(
                "INSERT INTO schedules (id, name, expression, action, target, enabled, retain, backup_scope, database_name, storage_id, active_from, created_at, website_id)
                 VALUES (7, 'nightly-site', '0 3 * * *', 'object_backup', 'ret.example.com', 1, 2, 'website', '', 0, 0, 100, 1)",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        // Create 1 manual copy + 3 scheduled copies (retain = 2 -> oldest scheduled copy must be pruned, manual must stay).
        let manual = backup_website(&state, "ret.example.com", 1, None, None, 0, None)
            .await
            .unwrap();
        let manual_id = manual["id"].as_i64().unwrap();

        let s1 = backup_website(&state, "ret.example.com", 1, None, None, 0, None)
            .await
            .unwrap();
        let s1_id = s1["id"].as_i64().unwrap();
        retention::after_success(&state, 7, s1_id, 2).await.unwrap();

        let s2 = backup_website(&state, "ret.example.com", 1, None, None, 0, None)
            .await
            .unwrap();
        let s2_id = s2["id"].as_i64().unwrap();
        retention::after_success(&state, 7, s2_id, 2).await.unwrap();

        let s3 = backup_website(&state, "ret.example.com", 1, None, None, 0, None)
            .await
            .unwrap();
        let s3_id = s3["id"].as_i64().unwrap();
        let pruned = retention::after_success(&state, 7, s3_id, 2).await.unwrap();
        assert_eq!(pruned, 1);

        let remaining_ids: Vec<i64> = db
            .with_conn(|c| {
                let mut stmt = c.prepare("SELECT id FROM backup_records ORDER BY id")?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .unwrap();
        assert_eq!(remaining_ids, vec![manual_id, s2_id, s3_id]);
        assert!(
            !layout
                .backup_dir
                .join("objects")
                .join(s1["filename"].as_str().unwrap())
                .exists()
        );

        let _ = fs::remove_dir_all(&root);
    }
}
