//! Build a portable single-database dump without publishing it as a backup.
use super::super::super::dump;
use super::super::{input::spool, packed::capture, stream::Format};
use crate::{databases::diagnostics::Source, tasks::Control};
use anyhow::Result;
use std::{
    fs::File,
    path::PathBuf,
    process::{Command, Stdio},
};

pub(super) async fn clients(
    source: &Source,
    target: &Source,
    from: &str,
    to: &str,
    format: Format,
) -> Result<(Command, Command)> {
    let mut import = super::super::client::command(target, to, format)?;
    if matches!(target, Source::Saved(_)) {
        dump::version(&import).await?;
        if target.engine() == "postgres" {
            import.arg("--no-tablespaces");
        }
    } else if target.engine() == "postgres" {
        import.env("ARG_FORMAT", "copy");
    }
    let export = match source {
        Source::Installed { .. } => source.recipe_command("inventory_export", Some(from))?,
        Source::Saved(profile) if source.engine() == "mysql" => {
            let mut cmd = dump::mysql(profile).await?;
            cmd.args([
                "--skip-triggers",
                "--skip-add-drop-table",
                "--skip-add-locks",
                from,
            ]);
            cmd
        }
        Source::Saved(profile) => {
            let mut cmd = profile.sql_command("pg_dump");
            dump::version(&cmd).await?;
            cmd.args([
                "-w",
                "-Fc",
                "--no-owner",
                "--no-acl",
                "--no-tablespaces",
                "--no-subscriptions",
                "--no-publications",
                "-d",
                from,
            ]);
            cmd
        }
    };
    Ok((export, import))
}

pub(super) async fn stage(
    mut command: Command,
    dir: PathBuf,
    format: Format,
    task: i64,
    control: &mut Control,
) -> Result<File> {
    let (file, limit) = tokio::task::spawn_blocking(move || spool(&dir, 1)).await??;
    let mut sink = tokio::fs::File::from_std(file);
    command.stdin(Stdio::null());
    capture(
        command.into(),
        "database export",
        &mut sink,
        limit,
        control,
        "check read privileges and dump client compatibility",
    )
    .await?;
    let mut file = sink.into_std().await;
    tokio::task::spawn_blocking(move || {
        format.validate(&mut file, matches!(format, Format::Custom), task)?;
        Ok(file)
    })
    .await?
}
