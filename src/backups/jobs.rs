//! Manual object backups and transfers outlive their HTTP requests. Only the
//! worker holds the backup lock, and the record link never comes from log text.
use super::{BackupTask, RestorePlan, storage};
use crate::{
    state::AppState,
    tasks::{Cancelled, Control},
};
use anyhow::{Context, Result, ensure};
use rusqlite::params;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StoredCopyRequest {
    sha256: String,
    storage_id: i64,
}

fn check_linked_database(
    state: &AppState,
    id: i64,
    profile: &str,
    database: &str,
) -> anyhow::Result<()> {
    let site = crate::sites::apply::fetch_site(state, id)?
        .ok_or_else(|| anyhow::anyhow!("website no longer exists"))?;
    let binding = &site.spec["database"];
    anyhow::ensure!(
        !database.is_empty() && binding["profile"] == profile && binding["name"] == database,
        "linked database changed; refresh before continuing"
    );
    Ok(())
}

#[derive(Deserialize)]
pub struct RestoreRequest {
    restore_directory: Option<String>,
    #[serde(skip)]
    restore_parent: Option<String>,
    database_plan: Option<Box<RestorePlan>>,
    website_confirmation: Option<String>,
    project_revision: Option<String>,
    compose_target: Option<String>,
    linked_website_id: Option<i64>,
    sha256: String,
    target_name: String,
    #[serde(default)]
    database_name: String,
    #[serde(default)]
    whole_instance: bool,
}

impl RestoreRequest {
    // Fail while the dialog is still open, before enqueueing or downloading
    // a large archive. Publication checks the destination again under lock.
    pub(crate) async fn preview_destination(&self, state: &AppState) -> Result<()> {
        if let Some(name) = self.compose_target.as_deref() {
            ensure!(
                self.target_name != name,
                "choose a different Compose project name"
            );
            crate::docker::compose_backup::destination(state, name).await?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct CreateObjectBackupRequest {
    expected: Option<crate::databases::Connection>,
    scope: String,
    #[serde(default)]
    directory_excludes: String,
    #[serde(default)]
    directory_identity: String,
    #[serde(default)]
    website_id: i64,
    website_root: Option<std::path::PathBuf>,
    website_database: Option<Box<super::website::Link>>,
    #[serde(default)]
    install_id: i64,
    #[serde(default)]
    project_revision: String,
    app_version: Option<String>,
    app_root: Option<std::path::PathBuf>,
    #[serde(default)]
    target_name: String,
    #[serde(default)]
    database_name: String,
    #[serde(default)]
    whole_instance: bool,
    #[serde(default)]
    storage_id: i64,
    storage_revision: i64,
}

pub(crate) enum Job {
    Create(CreateObjectBackupRequest),
    ImportApp(Box<super::app_import::Upload>),
    RemoveDatabase(Box<super::Removal>),
    ImportSql(Box<super::import::Import>),
    CopyDatabase(Box<super::import::copy::Request>),
    Restore(i64, RestoreRequest),
    InstanceRestore(i64, super::restore::instance::Request),
    Retrieve(i64),
    Upload(i64, StoredCopyRequest),
    VerifyRemote(i64, StoredCopyRequest),
    ReleaseLocal(i64, StoredCopyRequest),
}

struct Outcome {
    partial: bool,
    message: String,
}

impl CreateObjectBackupRequest {
    fn normalize(&mut self) -> Result<()> {
        self.scope = self.scope.trim().to_ascii_lowercase();
        ensure!(
            self.website_database.is_none() || self.scope == "website",
            "unexpected linked database"
        );
        self.database_name = self.database_name.trim().to_owned();
        self.directory_excludes =
            super::directory::exclusions(&self.scope, &self.directory_excludes)?;
        ensure!(
            self.scope != "directory" || self.target_name.trim() == self.target_name,
            "invalid directory path"
        );
        self.target_name = if self.scope == "panel" {
            "panel".to_owned()
        } else {
            self.target_name.trim().to_owned()
        };
        crate::databases::validate_backup_target(
            &self.scope,
            &self.database_name,
            self.whole_instance,
        )?;
        ensure!(
            self.storage_id >= 0
                && !self.target_name.is_empty()
                && self.target_name.len() <= if self.scope == "directory" { 4095 } else { 253 }
                && !self.target_name.chars().any(char::is_control),
            "invalid backup target"
        );
        ensure!(
            self.project_revision.is_empty()
                || (matches!(self.scope.as_str(), "app" | "compose")
                    && self.project_revision.len() == 64
                    && self.project_revision.bytes().all(|b| b.is_ascii_hexdigit())),
            "invalid project backup review"
        );
        match self.scope.as_str() {
            "website" => ensure!(
                self.website_id > 0 && self.website_root.is_some(),
                "select an existing website"
            ),
            "database" => ensure!(
                self.expected.is_some() || self.website_id > 0,
                "select a SQL connection"
            ),
            "compose" => ensure!(
                crate::docker::project_name(&self.target_name)
                    && !self.project_revision.is_empty()
                    && self.install_id == 0
                    && self.website_id == 0
                    && self.expected.is_none(),
                "select a managed Compose project"
            ),
            "app" => ensure!(
                self.install_id > 0
                    && self.app_version.is_some()
                    && self.app_root.is_some()
                    && self.website_id == 0,
                "select an installed application"
            ),
            "directory" => ensure!(
                self.install_id == 0
                    && self.website_id == 0
                    && self.expected.is_none()
                    && self.app_root.is_none()
                    && self.website_root.is_none(),
                "unexpected directory selection"
            ),
            "panel" => ensure!(self.website_id == 0, "unexpected website selection"),
            _ => anyhow::bail!("invalid backup scope"),
        }
        Ok(())
    }

    async fn create(&self, state: &AppState, task: i64) -> Result<Outcome> {
        let owner = BackupTask::Single(task);
        let record = if self.scope == "directory" {
            super::directory::create(
                state,
                &self.target_name,
                self.storage_id,
                owner,
                &self.directory_excludes,
                &self.directory_identity,
            )
            .await?
        } else if self.scope == "compose" {
            super::compose::create(
                state,
                &self.target_name,
                self.storage_id,
                task,
                &self.project_revision,
                false,
            )
            .await?
        } else if self.scope == "app" {
            super::backup_app(
                state,
                &self.target_name,
                self.install_id,
                self.app_version.as_deref().zip(self.app_root.as_deref()),
                &self.project_revision,
                self.storage_id,
                owner,
            )
            .await?
        } else if self.scope == "website" {
            super::backup_website(
                state,
                &self.target_name,
                self.website_id,
                self.website_root.as_deref(),
                self.website_database.as_deref(),
                self.storage_id,
                Some(owner),
            )
            .await?
        } else {
            if let Some(expected) = &self.expected {
                ensure!(self.scope == "database", "unexpected SQL connection");
                state
                    .db
                    .with_conn(|c| expected.check_profile(c, &self.target_name))?;
            }
            if self.website_id != 0 {
                check_linked_database(
                    state,
                    self.website_id,
                    &self.target_name,
                    &self.database_name,
                )?;
            }
            super::create_backup(
                state,
                &self.scope,
                &self.target_name,
                self.storage_id,
                &self.database_name,
                Some(owner),
            )
            .await?
        };
        let id = record["id"].as_i64().context("missing archive ID")?;
        let file = record["filename"]
            .as_str()
            .context("missing archive filename")?;
        let mut message = format!("[backup archived] #{id} · {file}\n");
        let partial = record["status"] == "partial";
        if partial {
            message.push_str("[backup partial]\n");
            message.push_str(record["error"].as_str().unwrap_or_default());
        } else if self.storage_id > 0 {
            message.push_str("[backup uploaded]");
        }
        if let Some(error) = record["resume_error"].as_str() {
            message.push_str(&format!("\n{error}"));
            return Ok(Outcome {
                partial: true,
                message,
            });
        }
        Ok(Outcome { partial, message })
    }
}

pub(crate) fn append_stage(state: &AppState, task: i64, stage: &str, detail: &str) -> Result<()> {
    let line = if detail.is_empty() {
        format!("[backup {stage}]\n")
    } else {
        format!("[backup {stage}] {detail}\n")
    };
    state.db.with_conn(|c| {
        let changed = c.execute(
            "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
            params![task, line],
        )?;
        ensure!(changed == 1, "backup task interrupted");
        Ok(())
    })
}

// Relinquish the cancellation handle before tar or the SQL exporter takes it.
pub(crate) async fn wait_for_backup(task: i64) -> Result<tokio::sync::OwnedMutexGuard<()>> {
    let mut ctrl = Control::register(task)?;
    let guard = tokio::select! {
        biased;
        _=ctrl.requested()=>return Err(Cancelled.into()),
        guard=crate::ops::lock_resource("backup")=>guard,
    };
    if ctrl.close().is_some() {
        return Err(Cancelled.into());
    }
    Ok(guard)
}

impl Job {
    fn metadata(&mut self) -> Result<(&'static str, String, Option<i64>)> {
        let (action, id) = match self {
            Self::CopyDatabase(request) => {
                return Ok(("backup.database_copy", request.label()?, None));
            }
            Self::ImportApp(request) => return Ok(("backup.import_app", request.label(), None)),
            Self::ImportSql(request) => return Ok(("backup.sql_import", request.label()?, None)),
            Self::RemoveDatabase(request) => {
                return Ok(("backup.drop_database", request.label()?, None));
            }
            Self::Create(request) => {
                request.normalize()?;
                let label = match request.scope.as_str() {
                    "panel" => request.scope.clone(),
                    "database" if request.whole_instance => {
                        format!("instance · {}", request.target_name)
                    }
                    "database" => format!(
                        "database · {} / {}",
                        request.target_name, request.database_name
                    ),
                    _ => match &request.website_database {
                        Some(link) => format!(
                            "website · {} + {} / {}",
                            request.target_name, link.profile, link.name
                        ),
                        None => format!("{} · {}", request.scope, request.target_name),
                    },
                };
                return Ok(("backup.create", label, None));
            }
            Self::InstanceRestore(id, req) => {
                ensure!(*id > 0, "invalid backup ID");
                return Ok(("backup.restore", req.label(*id)?, Some(*id)));
            }
            Self::Restore(id, req) => {
                if let Some(plan) = &req.database_plan {
                    ensure!(
                        plan.sha256 == req.sha256 && !req.whole_instance,
                        "backup changed"
                    );
                    if plan.website_id.is_some() {
                        ensure!(
                            req.database_name.is_empty()
                                && req.linked_website_id.is_none()
                                && req.website_confirmation.as_deref()
                                    == Some(
                                        format!("{} / {}", req.target_name, plan.database).as_str()
                                    ),
                            "confirm the website and linked database"
                        );
                    } else {
                        ensure!(
                            plan.profile == req.target_name
                                && plan.database == req.database_name
                                && !req.database_name.is_empty(),
                            "database target changed"
                        );
                    }
                } else {
                    ensure!(
                        req.database_name.is_empty() && req.website_confirmation.is_none(),
                        "confirm the database selection"
                    );
                }
                ("backup.restore", *id)
            }
            Self::Retrieve(id) => ("backup.retrieve", *id),
            Self::Upload(id, _) => ("backup.upload", *id),
            Self::VerifyRemote(id, _) => ("backup.verify_remote", *id),
            Self::ReleaseLocal(id, _) => ("backup.release_local", *id),
        };
        ensure!(id > 0, "invalid backup ID");
        Ok((action, format!("#{id}"), Some(id)))
    }

    // Keep only the selected address revision in the queue. Credentials are
    // loaded by the worker once it owns the backup lock.
    fn destination(&self, state: &AppState) -> Result<Option<(i64, i64)>> {
        let selection = match self {
            Self::Create(req) => {
                state.db.with_conn(|c| {
                    storage::targets::verify(c, req.storage_id, req.storage_revision)
                })?;
                (req.storage_id, req.storage_revision)
            }
            Self::Upload(_, req) => {
                let revision = storage::targets::revision(&state.db, req.storage_id)?;
                (req.storage_id, revision)
            }
            Self::VerifyRemote(id, _) | Self::ReleaseLocal(id, _) | Self::Retrieve(id) => {
                let copy = super::copies::RemoteCopy::load(state, *id)?;
                if let Self::VerifyRemote(_, req) | Self::ReleaseLocal(_, req) = self {
                    copy.confirm(req.storage_id, &req.sha256)?;
                }
                (copy.target.id, copy.target.revision)
            }
            _ => return Ok(None),
        };
        Ok(Some(selection))
    }

    async fn execute(
        self,
        state: &AppState,
        task: i64,
        action: &str,
        destination: Option<(i64, i64)>,
    ) -> Result<Outcome> {
        let _guard = wait_for_backup(task).await?;
        ensure!(
            self.destination(state)? == destination,
            "storage target changed while waiting"
        );
        append_stage(state, task, action.trim_start_matches("backup."), "")?;
        let message = match self {
            Self::Create(request) => return request.create(state, task).await,
            Self::ImportApp(request) => request.execute(state, task).await?,
            Self::CopyDatabase(request) => request.execute(state, task).await?,
            Self::ImportSql(request) => request.execute(state, task).await?,
            Self::RemoveDatabase(request) => request.execute(state, task).await?,
            Self::Retrieve(id) => {
                super::copies::retrieve(state, id).await?;
                format!("[backup retrieved] #{id}")
            }
            Self::VerifyRemote(id, req) => {
                let copy = super::copies::RemoteCopy::load(state, id)?;
                copy.confirm(req.storage_id, &req.sha256)?;
                copy.verify(state, task).await?;
                format!("[backup verified_remote] #{id}")
            }
            Self::ReleaseLocal(id, req) => {
                let copy = super::copies::RemoteCopy::load(state, id)?;
                copy.confirm(req.storage_id, &req.sha256)?;
                copy.release(state, task, None).await?;
                format!("[backup released] #{id}")
            }
            Self::Upload(id, req) => {
                super::upload::retry(state, id, req.storage_id, &req.sha256).await?;
                format!("[backup uploaded] #{id}")
            }
            Self::InstanceRestore(id, req) => req.execute(state, id, task).await?,
            Self::Restore(id, req) => {
                let matches = state.db.with_conn(|c| {
                    Ok(c.query_row(
                        "SELECT EXISTS(SELECT 1 FROM backup_records
                         WHERE id=?1 AND sha256=?2 AND database_name=?3
                           AND (scope='database' AND database_name='')=?4)",
                        params![id, req.sha256, req.database_name, req.whole_instance],
                        |row| row.get::<_, bool>(0),
                    )?)
                })?;
                ensure!(
                    matches,
                    "backup selection changed; refresh before restoring"
                );
                if let Some(site_id) = req.linked_website_id {
                    check_linked_database(state, site_id, &req.target_name, &req.database_name)?;
                }
                super::restore_backup(
                    state,
                    id,
                    &req.target_name,
                    req.database_plan.as_deref(),
                    super::restore::ProjectReview {
                        revision: req.project_revision.as_deref(),
                        compose_target: req.compose_target.as_deref(),
                    },
                    req.restore_directory
                        .as_deref()
                        .zip(req.restore_parent.as_deref()),
                    |stage, detail| {
                        // A progress write must not interrupt an import or change its outcome.
                        if let Err(err) = append_stage(state, task, stage, detail) {
                            tracing::warn!("backup task #{task} progress unavailable: {err}");
                        }
                    },
                )
                .await?;
                match req.restore_directory.or(req.compose_target) {
                    Some(path) => format!("[backup restored] #{id} · {path}"),
                    None => format!("[backup restored] #{id}"),
                }
            }
        };
        Ok(Outcome {
            partial: false,
            message,
        })
    }

    pub(crate) fn submit(mut self, state: AppState, actor: String, ip: String) -> Result<i64> {
        let (action, target, record) = self.metadata()?;
        match &mut self {
            Self::Create(req) if req.scope == "directory" => {
                super::directory::confirm(&state, &req.target_name, &req.directory_identity)?;
            }
            Self::Restore(_, req) => {
                if let Some(path) = &req.restore_directory {
                    req.restore_parent = Some(super::directory::parent_identity(
                        &state,
                        &req.target_name,
                        path,
                    )?);
                }
            }
            _ => {}
        }
        let destination = self.destination(&state)?;
        let task = state.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let inserted = tx.execute(
                "INSERT INTO tasks(action,target,status,created_at,output)
                 SELECT ?1,?2,'running',unixepoch(),?3
                 WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE status='running'
                   AND action=?1 AND target=?2)",
                params![action, target, format!("[backup queued] {target}\n")],
            )?;
            ensure!(inserted == 1, "this backup operation is already running");
            let task = tx.last_insert_rowid();
            if let Self::ImportSql(request) = &self
                && let Some(receipt) = request.receipt()
            {
                receipt.save(&tx, task)?;
            }
            if let Some(id) = record {
                let linked = tx.execute(
                    "INSERT INTO backup_task_records(task_id, record_id)
                     SELECT ?1,id FROM backup_records WHERE id=?2
                       AND NOT EXISTS(SELECT 1 FROM backup_task_records b
                           JOIN tasks t ON t.id=b.task_id
                           WHERE b.record_id=?2 AND t.status='running')",
                    params![task, id],
                )?;
                ensure!(linked == 1, "backup record not found or already in use");
            }
            tx.commit()?;
            Ok(task)
        })?;
        state
            .db
            .log_operation("backup", action, &target, &actor, &ip, "started");
        tokio::spawn(async move {
            let worker = state.clone();
            let result =
                tokio::spawn(async move { self.execute(&worker, task, action, destination).await })
                    .await;
            let (status, output) = match result {
                Ok(Ok(outcome)) => (
                    if outcome.partial {
                        "partial"
                    } else {
                        "success"
                    },
                    outcome.message,
                ),
                Ok(Err(err)) if err.is::<Cancelled>() => ("cancelled", format!("{err}")),
                Ok(Err(err)) => ("failed", format!("{err:#}")),
                Err(_) => ("failed", "backup worker interrupted".to_owned()),
            };
            if let Err(error) = state.db.with_conn(|c| {
                c.execute(
                    "UPDATE tasks SET status=?2,output=output||?3,finished_at=unixepoch()
                     WHERE id=?1 AND status='running'",
                    params![task, status, output],
                )?;
                Ok(())
            }) {
                tracing::error!("finish backup task #{task}: {error}");
            }
            state
                .db
                .log_operation("backup", action, &target, &actor, &ip, status);
        });
        Ok(task)
    }
}
