//! A named database and an entire server profile are different restore targets.
//! Keep the original target pinned for the dump, pre-restore copy and import.

pub(crate) mod batch;
mod catalog;
mod dump;
pub(crate) mod import;
pub(super) mod inventory;
mod removal;
use super::drain_errors;
use crate::databases::{ProfileCreds, client_error, load_profile};
use crate::state::AppState;
use anyhow::{Context, Result, bail, ensure};
pub(crate) use catalog::RestorePlan;
use flate2::Compression;
use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
pub(crate) use removal::{Removal, RemovalTarget};
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;

pub(super) struct Profile {
    credentials: ProfileCreds,
    database: String,
}

/// A safety dump and the operation it protects must use the very same
/// connection. Keep the lock alive even if the blocking export is detached.
pub(super) struct Reservation {
    pub profile: Profile,
    _server: tokio::sync::OwnedMutexGuard<()>,
}

impl Reservation {
    pub(super) async fn dump(
        self: Arc<Self>,
        path: std::path::PathBuf,
        task: Option<i64>,
    ) -> Result<()> {
        let db = &self.profile;
        let (bin, command) = match db.engine() {
            "mysql" => {
                let mut command = if db.database.is_empty() {
                    let mut cmd = db.credentials.sql_command("mysqldump");
                    cmd.args(["--single-transaction", "--quick"]);
                    cmd
                } else {
                    dump::mysql(&db.credentials).await?
                };
                command.args(["--routines", "--events", "--triggers"]);
                if db.database.is_empty() {
                    command.arg("--all-databases");
                } else {
                    command.arg(&db.database);
                }
                ("mysqldump", command)
            }
            "postgres" => {
                let bin = if db.database.is_empty() {
                    "pg_dumpall"
                } else {
                    "pg_dump"
                };
                let mut command = db.credentials.sql_command(bin);
                command.arg("--no-password");
                if !db.database.is_empty() {
                    command.args([
                        "--clean",
                        "--if-exists",
                        "--format=plain",
                        "-d",
                        &db.database,
                    ]);
                }
                (bin, command)
            }
            _ => bail!("only mysql and postgres profiles support SQL backup"),
        };
        tokio::task::spawn_blocking(move || {
            let _server = self;
            stream_sql_dump_gzip(command, bin, &path, task)
        })
        .await?
    }
}

impl Profile {
    pub(super) fn reserve(self) -> Result<Arc<Reservation>> {
        let conn = &self.credentials.connection;
        let server = crate::databases::bindings::exclusive(&conn.host, conn.port)?;
        Ok(Arc::new(Reservation {
            profile: self,
            _server: server,
        }))
    }

    pub(super) fn load(state: &AppState, name: &str, database: &str) -> Result<Self> {
        let credentials = load_profile(state, name)?;
        crate::databases::validate_database(&credentials.connection.engine, database)?;
        Ok(Self {
            credentials,
            database: database.into(),
        })
    }
    pub(super) fn identity(&self) -> String {
        let c = &self.credentials.connection;
        format!(
            "{}:{}:{}:{}",
            self.credentials.created_at, c.engine, c.host, c.port
        )
    }
    pub(super) fn engine(&self) -> &str {
        &self.credentials.connection.engine
    }

    pub(super) fn restore(&self, path: &Path) -> Result<()> {
        let mut args: Vec<String> = Vec::new();
        let bin = match self.engine() {
            "mysql" => {
                args.extend([
                    "--binary-mode".into(),
                    "--local-infile=0".into(),
                    "--skip-reconnect".into(),
                    "--max-allowed-packet=1G".into(),
                ]);
                if !self.database.is_empty() {
                    args.push(self.database.clone());
                }
                "mysql"
            }
            "postgres" => {
                args.extend([
                    "-X".into(),
                    "-w".into(),
                    "-v".into(),
                    "ON_ERROR_STOP=1".into(),
                    "-d".into(),
                ]);
                if self.database.is_empty() {
                    args.push("postgres".into());
                } else {
                    // No CREATE DATABASE or cross-database reconnects in this format.
                    args.extend([
                        self.database.clone(),
                        "--single-transaction".into(),
                        "-f".into(),
                        "-".into(),
                    ]);
                }
                "psql"
            }
            _ => bail!("only mysql and postgres profiles support SQL restore"),
        };
        stream_sql_restore(&self.credentials, bin, &args, path)
    }
}

/// Streams a database dump binary's stdout directly through gzip into `dst_gz` with
/// constant ~64 KiB memory overhead regardless of database size.
fn stream_sql_dump_gzip(
    mut cmd: Command,
    bin: &str,
    dst_gz: &Path,
    task: Option<i64>,
) -> Result<()> {
    let tmp = dst_gz.with_extension("gz.tmp");
    let control = task.map(crate::tasks::Control::register).transpose()?;
    cmd.process_group(0);
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("{bin} CLI not installed on host"))?;

    let mut stdout = child.stdout.take().context("missing dump stdout")?;
    let err_handle = drain_errors(child.stderr.take().context("missing dump stderr")?);

    let tmp_copy = tmp.clone();
    let (status, copy_res) = std::thread::scope(|scope| {
        let worker = scope.spawn(move || -> Result<()> {
            let tmp = &tmp_copy;

            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let file = options.open(tmp)?;
            let mut gz = GzEncoder::new(file, Compression::default());
            ensure!(
                io::copy(&mut stdout, &mut gz)? > 0,
                "{bin} produced no backup"
            );
            let mut inner = gz.finish()?;
            inner.flush()?;
            inner.sync_all()?;
            Ok(())
        });
        let outcome = crate::tasks::wait_export(&mut child, control);
        let copied = worker
            .join()
            .unwrap_or_else(|_| Err(anyhow::anyhow!("SQL compression interrupted")));
        (outcome, copied)
    });
    let detail = err_handle.join().unwrap_or_default();
    if !status.as_ref().is_ok_and(|s| s.success()) || copy_res.is_err() {
        let _ = fs::remove_file(&tmp);
        let exit = status?;
        if !exit.success() && !detail.is_empty() {
            bail!("{bin} failed ({exit}): {}", client_error(&detail));
        }
        copy_res?;
        bail!("{bin} failed ({exit})");
    }
    if let Err(error) = fs::rename(&tmp, dst_gz) {
        let _ = fs::remove_file(&tmp);
        return Err(error.into());
    }
    Ok(())
}

pub(super) fn validate_dump(path: &Path) -> Result<()> {
    let src = File::open(path)?;
    ensure!(src.metadata()?.len() > 0, "empty SQL backup");
    if path.extension().is_some_and(|e| e == "gz") {
        let mut data = flate2::read::MultiGzDecoder::new(src);
        ensure!(
            io::copy(&mut data, &mut io::sink())? > 0,
            "empty SQL backup"
        );
    }
    Ok(())
}

/// Streams a `.sql.gz` or `.sql` backup file directly into `mysql` / `psql` stdin.
fn stream_sql_restore(
    credentials: &ProfileCreds,
    bin: &str,
    args: &[String],
    src_file: &Path,
) -> Result<()> {
    let mut src = File::open(src_file)?;
    let mut command = credentials.sql_command(bin);
    command.args(args);
    restore_client(command, bin, 0, move |stdin| {
        if src_file.extension().is_some_and(|e| e == "gz") {
            io::copy(&mut MultiGzDecoder::new(src), stdin)?;
        } else {
            io::copy(&mut src, stdin)?;
        }
        Ok(())
    })
}

// Only return the numeric source location. Client stderr can include whole
// rows, credentials, or the SQL statement which failed.
fn restore_error(detail: &str, header_lines: u64) -> String {
    let reason = client_error(detail);
    let line = detail.lines().find_map(|line| {
        let position = if line.starts_with("ERROR ") {
            line.split_once(" at line ")?.1
        } else {
            line.strip_prefix("psql:<stdin>:")
                .or_else(|| line.strip_prefix("psql:-:"))?
        };
        position
            .split_once(':')?
            .0
            .parse::<u64>()
            .ok()?
            .checked_sub(header_lines)
            .filter(|n| *n > 0)
    });
    match line {
        Some(number) => format!("{reason} (line {number})"),
        None => reason.to_owned(),
    }
}

fn restore_client(
    mut command: std::process::Command,
    bin: &str,
    header_lines: u64,
    feed: impl FnOnce(&mut std::process::ChildStdin) -> Result<()>,
) -> Result<()> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("cannot start {bin} on this host"))?;
    let mut stdin = child.stdin.take().context("missing restore stdin")?;
    let errors = drain_errors(child.stderr.take().context("missing restore stderr")?);
    let feed_res = feed(&mut stdin);
    // If reading the archive fails, do not send normal EOF to a client waiting
    // to commit a transaction. Close the pipe only after stopping the client.
    let interrupted = feed_res.as_ref().is_err_and(|error| {
        error
            .downcast_ref::<io::Error>()
            .is_none_or(|e| e.kind() != io::ErrorKind::BrokenPipe)
    });
    if interrupted {
        let _ = child.kill();
    }
    drop(stdin);
    let status = child.wait()?;
    let detail = errors.join().unwrap_or_default();
    if interrupted {
        feed_res.context("could not stream the backup to the database client")?;
    } else {
        ensure!(
            status.success(),
            "{bin} restore failed: {}",
            restore_error(&detail, header_lines)
        );
        feed_res.context("database client ended before import completed")?;
    }
    Ok(())
}
