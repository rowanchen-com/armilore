//! Prepare container and saved-profile tools without passing credentials to version probes.
use crate::databases::ProfileCreds;
use anyhow::{Context, Result, ensure};
use std::process::Command;

pub(super) async fn version(profile: &ProfileCreds, program: &str) -> Result<String> {
    let mut command = profile.sql_version_command(program).await?.into();
    let version = crate::ops::bounded_output(&mut command, 8)
        .await
        .with_context(|| format!("cannot identify {program} client"))?;
    ensure!(!version.is_empty(), "empty database client version");
    Ok(version.to_ascii_lowercase())
}

// A single-database dump must not include the source server's GTID state.
// The utility can be a MariaDB compatibility binary on a MySQL connection.
pub(super) async fn mysql(profile: &ProfileCreds) -> Result<Command> {
    let client = version(profile, "mysqldump").await?;
    let mut command = profile.sql_command("mysqldump").await?;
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

/// Instance backups restore into an empty database, potentially under a different
/// owner. Saved profiles also support in-place recovery and whole-server exports.
pub(super) async fn backup(
    profile: &ProfileCreds,
    database: &str,
    empty_target: bool,
) -> Result<(&'static str, Command)> {
    match profile.connection.engine.as_str() {
        "mysql" => {
            let mut command = if database.is_empty() {
                let mut cmd = profile.sql_command("mysqldump").await?;
                cmd.args(["--single-transaction", "--quick", "--hex-blob"]);
                cmd
            } else {
                mysql(profile).await?
            };
            command.args(["--routines", "--events", "--triggers"]);
            if database.is_empty() {
                command.arg("--all-databases");
            } else {
                if empty_target {
                    command.arg("--skip-add-drop-table");
                }
                command.arg(database);
            }
            Ok(("mysqldump", command))
        }
        "postgres" => {
            let bin = if database.is_empty() {
                "pg_dumpall"
            } else {
                "pg_dump"
            };
            let mut command = profile.sql_command(bin).await?;
            command.arg("--no-password");
            if !database.is_empty() {
                if empty_target {
                    command.args(["--no-owner", "--no-acl", "--no-tablespaces"]);
                } else {
                    command.args(["--clean", "--if-exists"]);
                }
                command.args(["--format=plain", "-d", database]);
            }
            Ok((bin, command))
        }
        _ => anyhow::bail!("only mysql and postgres profiles support SQL backup"),
    }
}
