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
use std::io::{self, Seek, Write};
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
        let (bin, command) = dump::backup(&db.credentials, &db.database, false).await?;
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

    pub(super) async fn restore_command(&self) -> Result<Command> {
        restore_command(&self.credentials, &self.database, false).await
    }
}

/// All imports use the selected endpoint's client, with SQL or custom data on stdin.
pub(super) async fn restore_command(
    profile: &ProfileCreds,
    database: &str,
    custom: bool,
) -> Result<Command> {
    match profile.connection.engine.as_str() {
        "mysql" if !custom => {
            let mut command = profile.sql_command("mysql").await?;
            command.args([
                "--batch",
                "--binary-mode",
                "--local-infile=0",
                "--skip-reconnect",
                "--max-allowed-packet=1G",
                "--default-character-set=utf8mb4",
            ]);
            if !database.is_empty() {
                command.arg(format!("--database={database}"));
            }
            Ok(command)
        }
        "postgres" if custom && !database.is_empty() => {
            let mut command = profile.sql_command("pg_restore").await?;
            command.args([
                "-w",
                "--exit-on-error",
                "--single-transaction",
                "--no-owner",
                "--no-acl",
                "-d",
                database,
            ]);
            Ok(command)
        }
        "postgres" if !custom => {
            let mut command = profile.sql_command("psql").await?;
            command.args(["-X", "-w", "-q", "-v", "ON_ERROR_STOP=1", "-d"]);
            if database.is_empty() {
                command.arg("postgres");
            } else {
                command.args([database, "--single-transaction", "-f", "-"]);
            }
            Ok(command)
        }
        _ => bail!("unsupported SQL client or archive format"),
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
        .with_context(|| format!("cannot start {bin} for this SQL connection"))?;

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
    if let Err(error) = crate::ops::rename_exclusive(&tmp, dst_gz) {
        let _ = fs::remove_file(&tmp);
        return Err(error.into());
    }
    Ok(())
}

pub(super) fn validate_dump(path: &Path) -> Result<()> {
    validate_sql_file(
        &mut crate::ops::reader::open(path)?,
        path.extension().is_some_and(|e| e == "gz"),
    )
}

fn validate_sql_file(src: &mut File, gzip: bool) -> Result<()> {
    ensure!(src.metadata()?.len() > 0, "empty SQL backup");
    if gzip {
        let mut data = MultiGzDecoder::new(src);
        ensure!(
            io::copy(&mut data, &mut io::sink())? > 0,
            "empty SQL backup"
        );
    }
    Ok(())
}

/// Keep the same descriptor between checksum verification and the first SQL write.
pub(super) struct VerifiedDump {
    file: File,
    before: fs::Metadata,
    gzip: bool,
}

impl VerifiedDump {
    pub(super) fn open(path: &Path, digest: &str) -> Result<Self> {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?;
        let before = file.metadata()?;
        ensure!(before.is_file(), "not a regular SQL archive");
        ensure!(
            super::snapshots::digest_reader(&mut file)? == digest,
            "archive checksum differs from the backup record"
        );
        let gzip = path.extension().is_some_and(|e| e == "gz");
        file.rewind()?;
        validate_sql_file(&mut file, gzip)?;
        file.rewind()?;
        ensure!(
            crate::ops::metadata_unchanged(&before, &file.metadata()?)?,
            "SQL archive changed during verification"
        );
        Ok(Self { file, before, gzip })
    }

    pub(super) fn restore(self, command: Command) -> Result<()> {
        ensure!(
            crate::ops::metadata_unchanged(&self.before, &self.file.metadata()?)?,
            "SQL archive changed before import"
        );
        restore_file(command, self.file, self.gzip)
    }
}

fn restore_file(command: Command, mut src: File, gzip: bool) -> Result<()> {
    restore_client(command, "SQL", 0, move |stdin| {
        if gzip {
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
        .with_context(|| format!("cannot start {bin} for this SQL connection"))?;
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
