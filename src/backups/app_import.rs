//! Uploads enter the backup ledger, never the live deployment. Only the normal
//! restore plan and confirmed restore job can replace an application directory.
mod archive;
mod reader;
pub(crate) use reader::visit_gzip;

use super::{app_settings::AppSettings, jobs, snapshots, source};
use crate::{
    catalog::{instances::snapshots as config, project_backup},
    files::Staging,
    ops,
    state::AppState,
};
use anyhow::{Context, Result, ensure};
use axum::body::Body;
use futures_util::StreamExt;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use std::{fs, path::Path, sync::Arc, time::Duration};
use tokio::{io::AsyncWriteExt, sync::OwnedMutexGuard, task::spawn_blocking};

const MAX_UPLOAD: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    pub(crate) install_id: i64,
    name: String,
    version: String,
    filename: String,
    size: u64,
}

pub(crate) struct Upload {
    selection: Selection,
    format: archive::Format,
    stage: Staging,
    _permit: OwnedMutexGuard<()>,
}

impl Selection {
    pub(crate) async fn receive(self, state: &AppState, body: Body) -> Result<Upload> {
        ensure!(
            (1..=MAX_UPLOAD).contains(&self.size),
            "invalid application archive size"
        );
        let format = archive::Format::parse(&self.filename)?;
        let current: bool = state.db.with_conn(|db| {
            Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM app_installs WHERE id=?1 AND name=?2
                 AND version=?3 AND deployment='container')",
                params![self.install_id, self.name, self.version],
                |r| r.get(0),
            )?)
        })?;
        ensure!(
            current && self.install_id > 0 && !self.version.is_empty(),
            "application changed"
        );
        // Do not block backups or deployment while waiting for the browser.
        let permit =
            ops::try_lock_resource("app-archive-import").context("application import busy")?;
        let worker = state.clone();
        let size = self.size;
        let stage = spawn_blocking(move || {
            let dir = super::prepare_objects(&worker)?;
            ensure!(
                ops::archive_space(&dir, size)?.sufficient,
                "insufficient backup space"
            );
            Staging::new(&dir)
        })
        .await??;
        let file = tokio::fs::OpenOptions::new()
            .mode(0o600)
            .create_new(true)
            .write(true)
            .open(stage.path().join("input"))
            .await?;
        let mut writer = tokio::io::BufWriter::with_capacity(128 * 1024, file);
        let mut stream = body.into_data_stream();
        let mut remaining = size;
        while let Some(frame) = tokio::time::timeout(Duration::from_secs(180), stream.next())
            .await
            .context("upload idle timeout")?
        {
            let bytes = frame.context("cannot read application archive")?;
            remaining = remaining
                .checked_sub(bytes.len() as u64)
                .context("application archive exceeds declared size")?;
            writer.write_all(&bytes).await?;
        }
        ensure!(remaining == 0, "incomplete application archive");
        writer.flush().await?;
        writer.get_ref().sync_all().await?;
        Ok(Upload {
            selection: self,
            format,
            stage,
            _permit: permit,
        })
    }
}

struct Original {
    id: i64,
    filename: String,
    settings: String,
}

// Do not publish a staging name that was replaced after verification.
fn check_file(path: &Path, before: &fs::Metadata) -> Result<()> {
    let after = path.symlink_metadata()?;
    ensure!(
        after.is_file() && ops::metadata_unchanged(before, &after)?,
        "application archive changed during verification"
    );
    Ok(())
}

impl Upload {
    pub(super) fn label(&self) -> String {
        self.selection.name.clone()
    }

    pub(super) async fn execute(self, state: &AppState, task: i64) -> Result<String> {
        jobs::append_stage(state, task, "verifying", "")?;
        let worker = state.clone();
        let verified = spawn_blocking(move || self.verify(&worker, task)).await??;
        jobs::append_stage(state, task, "checking", "")?;
        let selected = &verified.upload.selection;
        let mut source = source::lock(state, "app", &selected.name).await?;
        source.check_app_restore(selected.install_id, &selected.version)?;
        let mut revision = String::new();
        if let VerifiedArchive::New(imported) = &verified.archive
            && let Some(parts) = &imported.parts
        {
            let plan = project_backup::independent(state, selected.install_id).await?;
            let receipt = project_backup::Receipt::from(&plan);
            ensure!(
                receipt
                    .storage
                    .extras
                    .iter()
                    .map(|extra| extra.volume)
                    .eq(parts.iter().copied()),
                "project archive does not match the current mounts"
            );
            revision = plan.project_revision;
            Arc::get_mut(&mut source)
                .context("application reservation changed")?
                .project = Some(receipt);
        }
        let worker = state.clone();
        spawn_blocking(move || verified.publish(&worker, task, &source, &revision)).await?
    }

    fn verify(self, state: &AppState, task: i64) -> Result<Verified> {
        self.stage.checkpoint()?;
        let path = self.stage.path().join("input");
        let input = path.symlink_metadata()?;
        ensure!(
            input.is_file() && input.len() == self.selection.size,
            "invalid staged upload"
        );
        let digest = snapshots::digest(&path)?;
        let selected = &self.selection;
        let root = state.layout.docker_dir.join("apps").join(&selected.name);
        // A registered download can carry historical settings or a mount
        // receipt that exists only in this panel's database. Reuse its ID
        // (including rollback and retention protections) on an exact match.
        let original = state.db.with_conn(|db| {
            Ok(db
                .query_row(
                    "SELECT id,filename,app_settings FROM backup_records
                 WHERE scope='app' AND install_id=?1 AND target_name=?2 AND app_version=?3
                 AND size=?4 AND sha256=?5 AND source_ref=?6 ORDER BY id DESC LIMIT 1",
                    params![
                        selected.install_id,
                        selected.name,
                        selected.version,
                        selected.size,
                        digest,
                        root.to_string_lossy()
                    ],
                    |row| {
                        Ok(Original {
                            id: row.get(0)?,
                            filename: row.get(1)?,
                            settings: row.get(2)?,
                        })
                    },
                )
                .optional()?)
        })?;
        let (archive, metadata) = if let Some(original) = original {
            ensure!(
                matches!(self.format, archive::Format::Gzip),
                "expected a gzip application backup"
            );
            check_file(&path, &input)?;
            (VerifiedArchive::Existing(original, digest), input)
        } else {
            jobs::append_stage(state, task, "archiving", "")?;
            let imported = archive::normalize(self.stage.path(), self.format, selected)?;
            check_file(&path, &input)?;
            let output = self.stage.path().join("output").symlink_metadata()?;
            (VerifiedArchive::New(imported), output)
        };
        Ok(Verified {
            upload: self,
            archive,
            metadata,
        })
    }
}

enum VerifiedArchive {
    Existing(Original, String),
    New(archive::Imported),
}

struct Verified {
    upload: Upload,
    archive: VerifiedArchive,
    metadata: fs::Metadata,
}

impl Verified {
    fn publish(
        self,
        state: &AppState,
        task: i64,
        source: &source::Source,
        revision: &str,
    ) -> Result<String> {
        self.upload.stage.checkpoint()?;
        let stage = self.upload.stage.path();
        let selection = &self.upload.selection;
        let name = &selection.name;
        let (file, filename, id, digest, settings) = match self.archive {
            VerifiedArchive::Existing(original, digest) => {
                AppSettings::load(&state.db, source, name, &original.settings)?;
                (
                    stage.join("input"),
                    original.filename,
                    Some(original.id),
                    digest,
                    original.settings,
                )
            }
            VerifiedArchive::New(imported) => {
                let cfg = config::config(state, selection.install_id)?;
                let mut files = config::compose_files(state, &cfg)?;
                for (key, hash) in imported.deployment {
                    let current = files
                        .remove(&source.path.join(key))
                        .context("unexpected deployment file")?;
                    ensure!(
                        snapshots::digest_reader(current.as_bytes())? == hash,
                        "application archive deployment differs from the current instance"
                    );
                }
                ensure!(
                    files.is_empty(),
                    "application archive is missing deployment files"
                );
                let settings = AppSettings::capture(&state.db, source, name)?;
                let filename = format!(
                    "app-{}-import-{}.tar.gz",
                    super::safe_slug(name),
                    uuid::Uuid::new_v4().simple()
                );
                (
                    stage.join("output"),
                    filename,
                    None,
                    imported.sha256,
                    settings,
                )
            }
        };
        let path = super::record_path(state, "app", &filename)?;
        check_file(&file, &self.metadata)?;
        let size = self.metadata.len();
        let publish = id.is_none() || !path.try_exists()?;
        if publish {
            ops::rename_exclusive(&file, &path)?;
        } else {
            ensure!(
                snapshots::digest(&path)? == digest,
                "local copy checksum mismatch"
            );
        }
        let registered = state.db.with_conn(|db| {
            let tx = db.unchecked_transaction()?;
            let record =
                if let Some(id) = id {
                    let updated = tx.execute(
                        "UPDATE backup_records SET local_released_at=0 WHERE id=?1 AND scope='app'
                     AND install_id=?2 AND sha256=?3 AND filename=?4 AND app_settings=?5",
                        params![id, selection.install_id, digest, filename, settings],
                    )?;
                    ensure!(updated == 1, "original backup record changed");
                    id
                } else {
                    tx.execute(
                    "INSERT INTO backup_records(scope,target_name,filename,size,sha256,created_at,
                     source_ref,install_id,app_version,app_settings,project_revision)
                     VALUES('app',?1,?2,?3,?4,unixepoch(),?5,?6,?7,?8,?9)",
                    params![name, filename, size, digest, source.path.to_string_lossy(),
                        selection.install_id, selection.version, settings, revision],
                )?;
                    tx.last_insert_rowid()
                };
            let linked = tx.execute(
                "INSERT INTO backup_task_records(task_id,record_id)
                 SELECT ?1,?2 WHERE NOT EXISTS(
                   SELECT 1 FROM backup_task_records b JOIN tasks t ON t.id=b.task_id
                   WHERE b.record_id=?2 AND t.status='running')",
                params![task, record],
            )?;
            ensure!(linked == 1, "backup record already in use");
            tx.commit()?;
            Ok(record)
        });
        if publish && registered.is_err() {
            let _ = fs::remove_file(&path);
        }
        let record = registered?;
        Ok(format!("[backup archived] #{record} · {filename}"))
    }
}
