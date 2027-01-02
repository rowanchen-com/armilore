//! Object recovery runs under the backup resource lock. Only the registered
//! filename, digest and original remote path may be used to retrieve an object.
pub(crate) mod instance;
use super::{
    BackupSource,
    app_settings::AppSettings,
    create_locked,
    database::{Profile, RestorePlan, VerifiedDump, validate_dump},
    project::Prepared,
    record_path, resolve_record_file, snapshots, source,
};
use crate::{catalog::project_backup, state::AppState};
use anyhow::{Context, Result, bail, ensure};
use jiff::Timestamp;
use rusqlite::{OptionalExtension, params};
use std::path::Path;

fn begin(
    state: &AppState,
    id: i64,
    safety: i64,
    destination: Option<(&str, &super::sql_batch::Source)>,
) -> Result<i64> {
    let (name, instance) = destination.unzip();
    let instance = instance.map(serde_json::to_string).transpose()?;
    state.db.with_conn(|c| {
        c.query_row(
            "UPDATE backup_records SET restore_state='applying', restore_error='', restore_time=?1,
               instance_restore_target=?4, instance_restore_instance=?5,
               safety_id=CASE WHEN restore_state IN ('failed','interrupted') AND safety_id>0 THEN safety_id ELSE ?2 END
             WHERE id=?3 AND restore_state<>'applying' RETURNING safety_id",
            params![Timestamp::now().as_second(), safety, id, name, instance],
            |row| row.get(0),
        )
        .optional()?
        .context("backup record no longer available")
    })
}

fn finish(state: &AppState, id: i64, error: Option<&str>, directory: Option<&str>) -> Result<()> {
    let message = error
        .unwrap_or_default()
        .chars()
        .take(2048)
        .collect::<String>();
    state.db.with_conn(|conn|{
        let tx=conn.unchecked_transaction()?;
        let now=Timestamp::now().as_second();
        let changed=tx.execute(
            "UPDATE backup_records SET restore_state=?1,restore_error=?2,restore_time=?3,restored_directory=COALESCE(?5,restored_directory)
             WHERE id=?4 AND restore_state='applying'",
            params![if error.is_none(){"restored"}else{"failed"},message,now,id,directory.filter(|_|error.is_none())])?;
        ensure!(changed==1,"recovery state changed");
        if error.is_none(){
            tx.execute("UPDATE backup_records SET restore_state=CASE
                  WHEN website_database IS NOT NULL AND EXISTS(
                    SELECT 1 FROM backup_records copy WHERE copy.id=?2 AND copy.website_database IS NULL
                  ) THEN 'files_recovered' ELSE 'recovered' END,restore_time=?1,restore_error=''
               WHERE safety_id=?2 AND restore_state IN ('failed','interrupted')",params![now,id])?;
        }
        tx.commit()?;
        Ok(())
    })
}

pub(super) fn ensure_deletable(state: &AppState, id: i64, owner: Option<i64>) -> Result<()> {
    state.db.with_conn(|c|{
        let busy:bool=c.query_row("SELECT EXISTS(
            SELECT 1 FROM backup_task_records b JOIN tasks t ON t.id=b.task_id
            WHERE b.record_id=?1 AND t.status='running' AND (?2 IS NULL OR b.task_id<>?2))", params![id,owner], |r|r.get(0))?;
        ensure!(!busy,"a backup task is still using this archive");
        let protected:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM backup_records
            WHERE (safety_id=?1 OR (id=?1 AND safety_id>0)) AND restore_state IN ('applying','failed','interrupted'))",
            [id],|r|r.get(0))?;
        ensure!(!protected,"unresolved restore; keep the original and safety copy until recovery succeeds");
        let rollback:bool=c.query_row("SELECT EXISTS(
            SELECT 1 FROM backup_records b JOIN app_installs a ON a.id=b.install_id
            JOIN settings prev ON prev.key='previous_config:'||a.id
            WHERE b.id=?1 AND b.scope='app' AND json_extract(CASE WHEN json_valid(prev.value) THEN prev.value END,'$.backup_record')=b.id)",
            [id], |r|r.get(0))?;
        ensure!(!rollback,"keep the backup required by the current application rollback");
        Ok(())
    })
}

pub(super) async fn database_safety_copy(
    state: &AppState,
    target_name: &str,
    database: &str,
    server: &std::sync::Arc<super::database::Reservation>,
    task: Option<i64>,
) -> Result<i64> {
    let copy = create_locked(
        state,
        "database",
        target_name,
        0,
        database,
        task.map(super::BackupTask::Single),
        Some(BackupSource::Database(server.clone())),
    )
    .await?;
    verify_safety(state, "database", &copy).await
}

/// Read the registered file back before replacing live data. A digest from
/// the writer alone cannot tell us whether the safety copy is still readable.
pub(super) async fn verify_safety(
    state: &AppState,
    scope: &str,
    copy: &serde_json::Value,
) -> Result<i64> {
    let safety_id = copy["id"].as_i64().context("missing safety backup ID")?;
    let database = matches!(scope, "database" | "instance_database");
    let path = resolve_record_file(
        state,
        scope,
        copy["filename"]
            .as_str()
            .context("missing safety backup path")?,
    )?;
    let expected = copy["sha256"]
        .as_str()
        .context("missing safety digest")?
        .to_owned();
    tokio::task::spawn_blocking(move || -> Result<()> {
        ensure!(
            snapshots::digest(&path)? == expected,
            "safety backup checksum mismatch"
        );
        if database {
            validate_dump(&path)?;
        }
        Ok(())
    })
    .await??;

    Ok(safety_id)
}

struct RestoreTarget {
    scope: String,
    target_name: String,
    filename: String,
    expected_sha: String,
    source_ref: String,
    database: String,
    website_id: i64,
    install_id: i64,
    app_version: String,
    app_settings: Option<String>,
    website_database: Option<String>,
    database_defaults: Option<String>,
    instance_inventory: Option<String>,
}

impl RestoreTarget {
    fn load(state: &AppState, record_id: i64) -> Result<Self> {
        state.db.with_conn(|c| {
            c.query_row(
                "SELECT r.scope, CASE WHEN r.scope='website' THEN w.primary_domain ELSE r.target_name END, r.filename, r.sha256,
                    r.source_ref,r.database_name,r.website_id,r.install_id,r.app_version,r.app_settings,r.website_database,r.database_defaults,r.instance_inventory
             FROM backup_records r LEFT JOIN websites w ON r.scope='website' AND r.website_id=w.id
             WHERE r.id=?1 AND (r.scope<>'website' OR w.id IS NOT NULL)",
                [record_id],
                |r| {
                    Ok(Self {
                        scope: r.get(0)?,
                        target_name: r.get(1)?,
                        filename: r.get(2)?,
                        expected_sha: r.get(3)?,
                        source_ref: r.get(4)?,
                        database: r.get(5)?,
                        website_id: r.get(6)?,
                        install_id: r.get(7)?,
                        app_version: r.get(8)?,
                        app_settings: r.get(9)?,
                        website_database: r.get(10)?,
                        database_defaults: r.get(11)?,
                        instance_inventory: r.get(12)?,
                    })
                },
            )
            .optional()?
            .context("backup or original website no longer exists")
        })
    }

    async fn directory(
        &self,
        state: &AppState,
    ) -> Result<(std::sync::Arc<source::Source>, Option<AppSettings>)> {
        let source = source::lock(state, &self.scope, &self.target_name).await?;
        if self.scope == "website" {
            source.check_site_restore(state, self.website_id)?;
        } else {
            source.check_app_restore(self.install_id, &self.app_version)?;
        }
        let target = &source.path;
        ensure!(
            target == Path::new(&self.source_ref),
            "restore target directory has changed"
        );
        let settings = if self.scope == "app" {
            let raw = self
                .app_settings
                .as_deref()
                .context("missing application settings")?;
            Some(AppSettings::load(
                &state.db,
                &source,
                &self.target_name,
                raw,
            )?)
        } else {
            None
        };
        Ok((source, settings))
    }
}

pub(crate) async fn app_plan(state: &AppState, id: i64) -> Result<serde_json::Value> {
    let target = RestoreTarget::load(state, id)?;
    ensure!(target.scope == "app", "not an application backup");
    let (source, settings) = target.directory(state).await?;
    let app = source.app_activity(&target.target_name).await?;
    let project = settings.as_ref().and_then(|saved| saved.project.as_ref());
    let revision = if app.active.is_empty()
        && let Some(receipt) = project
    {
        let plan = project_backup::independent(state, source.install_id()).await?;
        receipt.verify(&plan)?;
        Some(plan.revision)
    } else {
        None
    };
    Ok(serde_json::json!({
        "project_revision":revision,
        "app": app,
        "name": target.target_name,
        "sha256": target.expected_sha,
        "upgrade_image": project.map(|receipt| &receipt.image_id),
        "storage":project.map(|r|r.storage.extras.iter().map(|e|serde_json::json!({
            "volume":e.volume,"source":e.source,"targets":e.targets
        })).collect::<Vec<_>>()).unwrap_or_default(),
    }))
}

#[derive(Default)]
pub(super) struct ProjectReview<'a> {
    pub revision: Option<&'a str>,
    pub compose_target: Option<&'a str>,
}

/// Restores a registered object backup after strict SHA-256
/// checksum validation and archive traversal checking.
pub(super) async fn restore_backup(
    state: &AppState,
    record_id: i64,
    confirmed_target: &str,
    plan: Option<&RestorePlan>,
    review: ProjectReview<'_>,
    restore_directory: Option<(&str, &str)>,
    report: impl Fn(&str, &str) + Sync,
) -> Result<()> {
    let selection = RestoreTarget::load(state, record_id)?;
    ensure!(
        selection.scope != "instance_database",
        "restore this database archive through its installed instance"
    );
    let ProjectReview {
        revision: project_revision,
        compose_target,
    } = review;
    ensure!(
        (selection.scope == "compose") == compose_target.is_some()
            && (selection.scope == "app" || project_revision.is_none()),
        "review the restore destination"
    );
    if let Some(name) = compose_target {
        ensure!(
            crate::docker::project_name(name) && name != selection.target_name,
            "choose a new Compose name"
        );
    }
    let RestoreTarget {
        scope,
        target_name,
        filename,
        expected_sha,
        database,
        source_ref,
        ..
    } = &selection;
    ensure!(
        confirmed_target == target_name.as_str(),
        "restore target changed; refresh before restoring"
    );
    ensure!(
        plan.is_some()
            == ((scope == "database" && !database.is_empty())
                || selection.website_database.is_some())
            && plan.and_then(|p| p.website_id)
                == selection
                    .website_database
                    .as_ref()
                    .map(|_| selection.website_id),
        "confirm the single-database restore target before starting"
    );
    ensure!(
        (scope == "directory") == restore_directory.is_some(),
        "select a new restore directory"
    );
    if let Some((path, expected)) = restore_directory {
        ensure!(target_name == source_ref, "directory backup path changed");
        ensure!(
            super::directory::parent_identity(state, target_name, path)? == expected,
            "restore parent changed while waiting"
        );
    }
    if scope == "panel" {
        bail!("Panel SQLite snapshots must be restored offline using `armilore restore --confirm`");
    }
    if !record_path(state, scope, filename)?.try_exists()? {
        report("retrieve", "");
        super::copies::retrieve(state, record_id).await?;
    }
    report("verifying", "");
    let local_path = resolve_record_file(state, scope, filename)?;
    let file = local_path.clone();
    let sql = if scope == "database" {
        let expected = expected_sha.clone();
        Some(tokio::task::spawn_blocking(move || VerifiedDump::open(&file, &expected)).await??)
    } else {
        let actual_sha = tokio::task::spawn_blocking(move || snapshots::digest(&file)).await??;
        ensure!(
            actual_sha == *expected_sha,
            "SHA-256 mismatch: backup artifact may be corrupted"
        );
        None
    };

    let mut started = false;
    let mut start = |safety_id| -> Result<()> {
        let protected = begin(state, record_id, safety_id, None)?;
        started = true;
        if protected > 0 {
            report("safety", &protected.to_string());
        }
        Ok(())
    };
    let result: Result<()> = async {
        match scope.as_str() {
            "compose" => {
                let name = compose_target.context("missing Compose destination")?;
                start(0)?;
                super::compose::restore(state, record_id, target_name, name, &local_path, &report)
                    .await?;
            }
            "directory" => {
                let (path, expected) = restore_directory.context("missing restore directory")?;
                let (raw, expected) = (path.to_owned(), expected.to_owned());
                let src = target_name.to_owned();
                let worker = state.clone();
                start(0)?;
                report("unpacking", &raw);
                tokio::task::spawn_blocking(move || {
                    super::directory::restore(&worker, &src, &raw, &local_path, &expected)
                })
                .await??;
            }
            "website" if selection.website_database.is_some() => {
                ensure!(project_revision.is_none(), "unexpected project revision");
                let (site, _) = selection.directory(state).await?;
                let link: super::website::Link = serde_json::from_str(
                    selection
                        .website_database
                        .as_deref()
                        .context("missing site binding")?,
                )?;
                let pair = super::website::Bundle::pin(state, site, &link)?;
                let input = super::website::Recovery {
                    record: record_id,
                    name: target_name,
                    archive: local_path,
                    defaults: selection
                        .database_defaults
                        .as_deref()
                        .context("missing database settings")?,
                    reviewed: plan.context("review the linked database before restoring")?,
                };
                input.restore(state, pair, &mut start, &report).await?;
            }
            "website" | "app" => {
                let (source, settings) = selection.directory(state).await?;
                source.require_idle(state, target_name).await?;
                let project = settings.as_ref().and_then(|saved| saved.project.as_ref());
                let (active, guarded) = if let Some(receipt) = project {
                    let current = project_backup::independent(state, source.install_id()).await?;
                    ensure!(
                        project_revision == Some(current.revision.as_str()),
                        "deployment changed; review the recovery plan again"
                    );
                    (Some(receipt.verify(&current)?), Some(Box::new(current)))
                } else {
                    ensure!(project_revision.is_none(), "unexpected deployment review");
                    (None, None)
                };
                let target = &source.path;
                report("unpacking", "");
                let dest = target.clone();
                let bundle = project.is_some_and(|receipt| !receipt.storage.extras.is_empty());
                let unpacked = tokio::task::spawn_blocking(move || {
                    Prepared::unpack(&local_path, &dest, bundle)
                })
                .await??;
                let before = match target.symlink_metadata() {
                    Ok(meta) => {
                        ensure!(meta.is_dir(), "invalid restore destination");
                        Some(meta)
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    Err(e) => return Err(e.into()),
                };
                let safety_id = if before.is_some() {
                    report("safeguard", "");
                    let input = if let Some(plan) = guarded {
                        // The original source retains the deployment locks
                        // until commit. Save the live mounts before switching.
                        let stopped = source::locked_container(state, &plan.cfg, None)?;
                        super::BackupSource::Project(stopped, plan)
                    } else {
                        super::BackupSource::Managed(source.clone())
                    };
                    let copy =
                        create_locked(state, scope, target_name, 0, "", None, Some(input)).await?;
                    verify_safety(state, scope, &copy).await?
                } else {
                    0
                };
                source.require_idle(state, target_name).await?;
                if let Some(receipt) = project {
                    receipt
                        .prepare_restore(unpacked.directory.staged_path(), target_name)
                        .await?;
                }
                start(safety_id)?;
                report("applying", "");
                let redirect = if let Some(receipt) = project.filter(|_| bundle) {
                    Some(
                        unpacked
                            .redirect(receipt, target_name, record_id, &report)
                            .await?,
                    )
                } else {
                    None
                };
                if let Some(receipt) = project {
                    let current = project_backup::independent(state, source.install_id()).await?;
                    ensure!(
                        project_revision == Some(current.revision.as_str())
                            && active.as_ref() == Some(&receipt.verify(&current)?),
                        "container changed while preparing restore"
                    );
                }
                let install = super::project::Install {
                    source,
                    settings,
                    record: record_id,
                    active,
                    redirect,
                    before,
                };
                let worker = state.clone();
                let name = target_name.to_owned();
                tokio::task::spawn_blocking(move || {
                    install.commit(&worker, &name, unpacked.directory)
                })
                .await??;
            }
            "database" => {
                let _database_guard = crate::ops::lock_resource("database").await;
                let server = Profile::load(state, target_name, database)?.reserve()?;
                let db = &server.profile;
                ensure!(
                    !source_ref.is_empty() && db.identity() == *source_ref,
                    "cannot verify original database profile"
                );
                let sql = sql.context("missing verified SQL archive")?;
                let mut safety_id = 0;
                if let Some(selection) = plan {
                    ensure!(
                        selection == &RestorePlan::load(state, record_id).await?,
                        "database changed since confirmation; reopen the restore dialog"
                    );
                }
                if !plan.is_some_and(RestorePlan::recreate) {
                    report("safeguard", "");
                    safety_id =
                        database_safety_copy(state, target_name, database, &server, None).await?;
                    if let Some(selection) = plan {
                        ensure!(
                            selection == &RestorePlan::load(state, record_id).await?,
                            "database changed during safety backup; import cancelled"
                        );
                    }
                }
                let command = db.restore_command().await?;
                start(safety_id)?;
                if let Some(selection) = plan.filter(|p| p.recreate()) {
                    report("recreating", database);
                    db.recreate(selection)
                        .await
                        .context("could not confirm database creation; no data imported")?;
                    report("recreated", database);
                    db.verify_created(selection)
                        .await
                        .context("new database retained; no data imported")?;
                }
                report("importing", database);
                let import = tokio::task::spawn_blocking(move || {
                    let _server = server;
                    sql.restore(command)
                })
                .await?;
                if plan.is_some_and(RestorePlan::recreate) {
                    import.context("import failed; new database retained for inspection")?;
                } else {
                    import?;
                }
            }
            other => bail!("unsupported restore scope: {other}"),
        }
        Ok(())
    }
    .await;
    if started {
        let error = result.as_ref().err().map(|e| format!("{e:#}"));
        finish(
            state,
            record_id,
            error.as_deref(),
            restore_directory
                .map(|(path, _)| path)
                .or(compose_target.filter(|_| result.is_ok())),
        )?;
    }
    result
}
