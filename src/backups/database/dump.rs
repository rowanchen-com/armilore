//! Prepare saved-profile tools without passing credentials to version probes.
use crate::databases::ProfileCreds;
use anyhow::{Context, Result, ensure};
use std::{
    process::{Command, Stdio},
    time::Duration,
};
use tokio::process::Command as AsyncCommand;

pub(super) async fn version(command: &Command) -> Result<String> {
    let program = command.get_program();
    let output = tokio::time::timeout(
        Duration::from_secs(8),
        AsyncCommand::new(program)
            .arg("--version")
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .context("database client version check timed out")?
    .with_context(|| format!("cannot start {}", program.to_string_lossy()))?;
    ensure!(output.status.success(), "cannot identify database client");
    Ok(String::from_utf8_lossy(&output.stdout).to_ascii_lowercase())
}

// A single-database dump must not include the source server's GTID state.
// The utility can be a MariaDB compatibility binary on a MySQL connection.
pub(super) async fn mysql(profile: &ProfileCreds) -> Result<Command> {
    let mut command = profile.sql_command("mysqldump");
    let client = version(&command).await?;
    command.args([
        "--single-transaction",
        "--quick",
        "--hex-blob",
        "--no-tablespaces",
        "--default-character-set=utf8mb4",
    ]);
    if !client.contains("mariadb") {
        command.arg("--set-gtid-purged=OFF");
    }
    Ok(command)
}
