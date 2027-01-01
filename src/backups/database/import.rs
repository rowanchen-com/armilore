//! A reviewed single-database import. The archive lock is held by jobs::Job.
//! Inputs are never catalogued as restorable panel backups.
mod client;
pub(crate) mod copy;
mod input;
mod intake;
mod packed;
mod review;
mod stream;

use super::{Profile, Reservation};
use crate::{
    backups::{jobs::append_stage, restore::database_safety_copy, snapshots},
    databases::{
        application_database,
        diagnostics::Source,
        target::{Pinned, Target},
        validate_database, validate_name,
    },
    files::resumable::StagedInput,
    state::AppState,
    tasks::{Cancelled, Control, UploadReceipt},
};
use anyhow::{Context, Result, ensure};
pub(crate) use input::Input;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{fs::File, sync::Arc};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    target: Target,
    database: String,
    pub input: Input,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Import {
    pub selection: Selection,
    revision: String,
    confirmation: String,
    #[serde(default)]
    sha256: String,
    #[serde(skip)]
    upload: Option<(StagedInput, UploadReceipt)>,
}

#[derive(Serialize)]
pub(crate) struct Review {
    name: String,
    bytes: u64,
    #[serde(flatten)]
    impact: review::Impact,
    engine: String,
    #[serde(skip)]
    format: packed::InputFormat,
    revision: String,
}

fn check_database(name: &str, source: &Source) -> Result<()> {
    let engine = source.engine();
    validate_database(engine, name)?;
    ensure!(
        application_database(engine, name),
        "select a single application database"
    );
    if let Source::Installed { sql_import, .. } = source {
        ensure!(*sql_import, "this SQL container does not support imports");
    }
    Ok(())
}

fn server_identity(pin: &Pinned) -> serde_json::Value {
    match &pin.source {
        Source::Saved(profile) => json!([profile.connection, profile.created_at]),
        Source::Installed { dir, profile, .. } => {
            json!([dir, profile.connection, profile.created_at])
        }
    }
}
fn target_label(target: &Target) -> Result<String> {
    Ok(match target {
        Target::Profile(p) => {
            ensure!(
                !p.profile.trim().is_empty()
                    && p.profile.len() <= 128
                    && !p.profile.chars().any(char::is_control),
                "invalid connection profile"
            );
            p.profile.trim().to_owned()
        }
        Target::Instance(id) => format!("#{id}"),
    })
}

impl Selection {
    async fn inspect(&self, state: &AppState, pin: &Pinned) -> Result<(Review, input::Selected)> {
        check_database(&self.database, &pin.source)?;
        let input = self.input.clone();
        let worker = state.clone();
        let selected = tokio::task::spawn_blocking(move || input.select(&worker)).await??;
        let engine = pin.source.engine();
        let format = packed::InputFormat::detect(&selected.name, engine == "postgres")?;
        let impact = review::inspect(state, &pin.source, &self.database).await?;
        let server = server_identity(pin);
        let fingerprint = serde_json::to_vec(&json!([
            pin.name,
            server,
            engine,
            self.database,
            impact.identity(),
            selected.name,
            selected.bytes,
            selected.revision
        ]))?;
        let review = Review {
            format,
            name: selected.name.clone(),
            bytes: selected.bytes,
            impact,
            engine: engine.to_owned(),
            revision: snapshots::digest_reader(fingerprint.as_slice())?,
        };
        Ok((review, selected))
    }

    pub(crate) async fn review(&self, state: &AppState) -> Result<Review> {
        let pin = self.target.pin(state).await?;
        let (review, _) = self.inspect(state, &pin).await?;
        Ok(review)
    }
}

impl Import {
    /// Keep the staged input and its idempotency receipt together until submission.
    pub(crate) fn with_upload(mut self, input: StagedInput, receipt: UploadReceipt) -> Self {
        self.upload = Some((input, receipt));
        self
    }

    pub(in crate::backups) fn receipt(&self) -> Option<&UploadReceipt> {
        self.upload.as_ref().map(|(_, receipt)| receipt)
    }

    pub(crate) fn label(&self) -> Result<String> {
        let selection = &self.selection;
        ensure!(
            self.sha256.is_empty()
                || (self.sha256.len() == 64 && self.sha256.bytes().all(|b| b.is_ascii_hexdigit())),
            "invalid SHA-256"
        );
        ensure!(
            self.revision.len() == 64
                && self.revision.bytes().all(|c| c.is_ascii_hexdigit())
                && !self.confirmation.is_empty()
                && self.confirmation == selection.database,
            "review and confirm the exact database name"
        );
        validate_name(&selection.database)?;
        let name = target_label(&selection.target)?;
        Ok(format!("{name} / {}", selection.database))
    }

    pub(in crate::backups) async fn execute(self, state: &AppState, task: i64) -> Result<String> {
        let mut control = Control::register(task)?;
        let selection = self.selection;
        let pin = selection.target.pin(state).await?;
        let (review, input) = selection.inspect(state, &pin).await?;
        ensure!(
            self.revision == review.revision,
            "database or input changed, review again"
        );
        let postgres = review.engine == "postgres";
        let dir = state.layout.backup_dir.clone();
        append_stage(
            state,
            task,
            "sql_check",
            &format!("{} · {} B", review.name, review.bytes),
        )?;
        let upload = self.upload.map(|(input, _)| input);
        let expected = self.sha256;
        let whole_file = !expected.is_empty();
        let progress = state.clone();
        let (file, sha256) = tokio::task::spawn_blocking(move || {
            // Limit the preparation log to nine milestones. The overall
            // progress bar measures the later database client transfer.
            let mut last = 0;
            input.freeze(&dir, upload, task, whole_file, |done, total| {
                let step = (u128::from(done) * 10) / u128::from(total);
                if step > last && step < 10 {
                    last = step;
                    let _ =
                        append_stage(&progress, task, "sql_preparing", &format!("{done} {total}"));
                }
            })
        })
        .await??;
        if whole_file {
            let actual = sha256.context("missing SQL input digest")?;
            ensure!(
                expected.eq_ignore_ascii_case(&actual),
                "[backup sql_mismatch] {expected} {actual}"
            );
            append_stage(state, task, "sql_sha256", &actual)?;
            append_stage(state, task, "sql_verified", "")?;
        }
        let (mut file, format) = review
            .format
            .open(
                file,
                state.layout.backup_dir.clone(),
                postgres,
                &mut control,
            )
            .await?;
        let file = tokio::task::spawn_blocking(move || -> Result<File> {
            format.validate(&mut file, postgres, task)?;
            Ok(file)
        })
        .await??;
        if control.close().is_some() {
            return Err(Cancelled.into());
        }
        let database = selection.database;
        append_stage(state, task, "sql_backup", "")?;
        // Retain the source and application guards through the import. Safety
        // copies use the same archive format and restoration UI as manual dumps.
        let command = super::restore_command(
            pin.source.profile(),
            &database,
            matches!(format, stream::Format::Custom),
        )
        .await?;
        let db = state.db.clone();
        let run = move || client::run(command, file, format, postgres, db, task);
        match pin.source {
            Source::Saved(credentials) => {
                let server = Arc::new(Reservation {
                    profile: Profile {
                        credentials,
                        database: database.clone(),
                    },
                    _server: pin.endpoint,
                });
                let id =
                    database_safety_copy(state, &pin.name, &database, &server, Some(task)).await?;
                append_stage(state, task, "safety", &id.to_string())?;
                let current = selection.target.resolve(state)?;
                ensure!(
                    review::inspect(state, &current, &database)
                        .await?
                        .identity()
                        == review.impact.identity(),
                    "database changed during the safety backup, import cancelled"
                );
                append_stage(state, task, "importing", &database)?;
                tokio::task::spawn_blocking(move || {
                    let _server = server;
                    run()
                })
                .await??;
            }
            Source::Installed { .. } => {
                let Target::Instance(instance) = selection.target else {
                    anyhow::bail!("missing SQL container")
                };
                let pin = Arc::new(pin);
                let id =
                    super::batch::safety_copy(state, instance, pin.clone(), &database, Some(task))
                        .await?;
                append_stage(state, task, "safety", &id.to_string())?;
                ensure!(
                    review::inspect(state, &pin.source, &database)
                        .await?
                        .identity()
                        == review.impact.identity(),
                    "database changed during the safety backup, import cancelled"
                );
                append_stage(state, task, "importing", &database)?;
                tokio::task::spawn_blocking(move || {
                    let _pin = pin;
                    run()
                })
                .await??;
            }
        }
        Ok(format!("[progress] 100\n[backup sql_done] {database}"))
    }
}
