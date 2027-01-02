//! One non-interactive client path for connection checks, inventory and administration.
use super::ProfileCreds;
use anyhow::{Context, Result, bail, ensure};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);

// A dropped client is not evidence that the server stopped its statement.
#[derive(Debug)]
pub(super) struct Interrupted(String);

impl std::fmt::Display for Interrupted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Interrupted {}

// Command stderr can include COPY rows or SQL statements. Only persist a classification.
pub(crate) fn client_error(detail: &str) -> &'static str {
    let err = detail.to_ascii_lowercase();
    if err.contains("lock wait timeout") || err.contains("lock timeout") || err.contains("deadlock")
    {
        "table is busy, lock wait failed"
    } else if err.contains("statement timeout") {
        "database statement timed out"
    } else if err.contains("must be owner")
        || err.contains("lacks maintain")
        || err.contains("not owner")
    {
        "insufficient privileges"
    } else if err.contains("no space left") || err.contains("disk full") {
        "not enough disk space"
    } else if err.contains("unknown collation")
        || err.contains("invalid locale")
        || err.contains("unsupported character set")
    {
        "server does not support the requested locale, character set or collation"
    } else if err.contains("duplicate key") || err.contains("duplicate entry") {
        "duplicate data conflicts with an existing key"
    } else if err.contains("foreign key constraint") {
        "foreign key constraint failed"
    } else if err.contains("unknown database") || err.contains("error 1049") {
        "database not found"
    } else if err.contains("does not exist") {
        "required database, role or object does not exist"
    } else if err.contains("lost connection")
        || err.contains("connection to server was lost")
        || err.contains("server closed the connection")
        || err.contains("server has gone away")
        || err.contains("terminating connection")
    {
        "connection lost"
    } else if err.contains("unsupported version") && err.contains("file header") {
        "archive version is newer than the installed pg_restore"
    } else if err.contains("invalid command \\restrict")
        || err.contains("unrecognized command \\restrict")
    {
        "update psql to a version supporting restricted mode"
    } else if err.contains("cannot run inside a transaction block") {
        "this dump contains statements incompatible with a single transaction"
    } else if err.contains("unsupported version")
        || err.contains("unrecognized configuration parameter")
    {
        "client or database version incompatible with this dump"
    } else if err.contains("syntax error") || err.contains("error 1064") {
        "SQL syntax rejected by the target server"
    } else if err.contains("packet") && err.contains("max_allowed_packet") {
        "statement exceeds the database packet limit"
    } else if err.contains("being accessed by other users") {
        "disconnect other sessions from the source database and retry"
    } else if err.contains("role owns objects")
        || err.contains("cannot be dropped because")
        || err.contains("dependent objects")
    {
        "role owns objects or still has grants, resolve dependencies first"
    } else if err.contains("role changed") {
        "role changed, refresh the list"
    } else if err.contains("incomplete revoke") {
        "some direct privileges could not be revoked, changes rolled back"
    } else if err.contains("incomplete grant") {
        "incomplete grants, changes rolled back"
    } else if err.contains("already exists")
        || err.contains("error 1396")
        || err.contains("error 1007")
    {
        "object already exists or account operation failed"
    } else if err.contains("access denied")
        || err.contains("authentication")
        || err.contains("auth failed")
        || err.contains("wrongpass")
    {
        "authentication or access denied"
    } else if err.contains("permission denied")
        || err.contains("privilege")
        || err.contains("error 1142")
    {
        "insufficient privileges"
    } else if err.contains("connection refused")
        || err.contains("can't connect")
        || err.contains("could not translate host")
    {
        "cannot connect to the database server"
    } else if err.contains("error 1819") {
        "password rejected by server policy"
    } else {
        "client request failed"
    }
}

pub(super) async fn execute(
    cmd: Command,
    tool: &str,
    sql: Option<&str>,
    limit: Duration,
) -> Result<String> {
    execute_batch(cmd, tool, sql, limit, false).await
}

pub(super) async fn execute_batch(
    mut cmd: Command,
    tool: &str,
    sql: Option<&str>,
    limit: Duration,
    require_clean: bool,
) -> Result<String> {
    cmd.kill_on_drop(true)
        .stdin(if sql.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let out = timeout(limit, async {
        let mut child = cmd
            .spawn()
            .with_context(|| format!("cannot start {tool}"))?;
        // Drain stdout and stderr while sending the batch. Neither pipe can block
        // the other on schemas with thousands of statements. Drop stdin at EOF.
        let pipe = child.stdin.take();
        let write = async move {
            if let Some(input) = sql {
                let mut stdin = pipe.context("client input unavailable")?;
                stdin.write_all(input.as_bytes()).await?;
            }
            Ok::<_, anyhow::Error>(())
        };
        let (sent, result) = tokio::join!(write, child.wait_with_output());
        let output = result.context("database client interrupted")?;
        if output.status.success() {
            sent.context("database client input interrupted")?;
        }
        Ok::<_, anyhow::Error>(output)
    })
    .await
    .with_context(|| format!("{tool} timed out"))??;

    if !out.status.success() {
        let reason = if tool == "mysql" && out.stdout.starts_with(b"account_locked") {
            "account created but grant or unlock failed, verify the locked account before retrying"
        } else {
            client_error(&String::from_utf8_lossy(&out.stderr))
        };
        if out.status.code().is_none()
            || matches!(
                reason,
                "connection lost"
                    | "cannot connect to the database server"
                    | "not enough disk space"
            )
        {
            return Err(Interrupted(format!("{tool}: {reason}")).into());
        }
        bail!("{tool}: {reason}");
    }
    // VACUUM and ANALYZE can skip a relation with a warning and exit successfully.
    if require_clean && !out.stderr.is_empty() {
        let detail = String::from_utf8_lossy(&out.stderr);
        let message = client_error(&detail);
        if message == "client request failed" {
            bail!("{tool}: maintenance emitted warnings, verify the table before retrying");
        }
        bail!("{tool}: {message}");
    }
    String::from_utf8(out.stdout).context("database client returned invalid UTF-8")
}

pub(crate) async fn run_mysql(p: &ProfileCreds, sql: &str) -> Result<String> {
    mysql_with_timeout(p, sql, DEFAULT_TIMEOUT).await
}

pub(super) async fn mysql_with_timeout(
    p: &ProfileCreds,
    sql: &str,
    limit: Duration,
) -> Result<String> {
    let mut cmd = Command::from(p.sql_command("mysql").await?);
    cmd.args([
        "--batch",
        "--skip-column-names",
        "--binary-mode",
        "--local-infile=0",
        "--default-character-set=utf8mb4",
        "--skip-reconnect",
    ]);
    execute(cmd, "mysql", Some(sql), limit).await
}

pub(crate) async fn run_psql(p: &ProfileCreds, sql: &str) -> Result<String> {
    postgres(p, "postgres", sql, false).await
}

pub(super) async fn postgres(
    p: &ProfileCreds,
    database: &str,
    sql: &str,
    atomic: bool,
) -> Result<String> {
    postgres_with_timeout(p, database, sql, atomic, DEFAULT_TIMEOUT).await
}

pub(super) async fn postgres_with_timeout(
    p: &ProfileCreds,
    database: &str,
    sql: &str,
    atomic: bool,
    limit: Duration,
) -> Result<String> {
    execute(
        postgres_command(p, database, atomic).await?,
        "psql",
        Some(sql),
        limit,
    )
    .await
}

pub(super) async fn postgres_command(
    p: &ProfileCreds,
    database: &str,
    atomic: bool,
) -> Result<Command> {
    let mut cmd = Command::from(p.sql_command("psql").await?);
    cmd.args([
        "-d",
        database,
        "-X",
        "-w",
        "-qAt",
        "-F",
        "\t",
        "-v",
        "ON_ERROR_STOP=1",
    ]);
    if atomic {
        cmd.arg("--single-transaction");
    }
    cmd.args(["-f", "-"]);
    Ok(cmd)
}

impl ProfileCreds {
    pub(crate) async fn probe(&self) -> Result<()> {
        let (response, expected) = match self.connection.engine.as_str() {
            "mysql" => (run_mysql(self, "SELECT 1;").await?, "1"),
            "postgres" => (run_psql(self, "SELECT 1;").await?, "1"),
            "redis" => (super::redis::ping(self).await?, "PONG"),
            "mongodb" => return super::mongo::probe(self).await,
            _ => bail!("unsupported database engine"),
        };
        ensure!(
            response.trim() == expected,
            "unexpected response from the database server"
        );
        Ok(())
    }
}
