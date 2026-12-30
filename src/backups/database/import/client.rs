use super::stream::Format;
use crate::db::Database;
use crate::{databases::diagnostics::Source, state::AppState};
use anyhow::{Result, ensure};
use std::{
    fs::File,
    io::{self, Read},
    process::Command,
    time::Instant,
};

pub(super) fn command(source: &Source, database: &str, format: Format) -> Result<Command> {
    let custom = matches!(format, Format::Custom);
    match source {
        Source::Installed { .. } => {
            let mut command = source.recipe_command("inventory_import", Some(database))?;
            command.env("ARG_FORMAT", if custom { "dump" } else { "sql" });
            Ok(command)
        }
        Source::Saved(profile) => {
            let mut command = if source.engine() == "mysql" {
                let mut command = profile.sql_command("mysql");
                command.args([
                    "--batch",
                    "--binary-mode",
                    "--local-infile=0",
                    "--skip-reconnect",
                    "--max-allowed-packet=1G",
                    "--default-character-set=utf8mb4",
                ]);
                command.arg(format!("--database={database}"));
                command
            } else if custom {
                let mut command = profile.sql_command("pg_restore");
                command.args([
                    "-w",
                    "--exit-on-error",
                    "--single-transaction",
                    "--no-owner",
                    "--no-acl",
                    "-d",
                    database,
                ]);
                command
            } else {
                let mut command = profile.sql_command("psql");
                command.args([
                    "-X",
                    "-w",
                    "-q",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "--single-transaction",
                    "-d",
                    database,
                    "-f",
                    "-",
                ]);
                command
            };
            command.env_remove("PGOPTIONS");
            Ok(command)
        }
    }
}

// Measure the original file, including compressed input. A complete read
// still needs a successful client exit before the task reaches 100%.
struct Transfer {
    file: File,
    size: u64,
    read: u64,
    last_percent: u64,
    last_update: Instant,
    db: Database,
    task: i64,
}
impl Read for Transfer {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let bytes = self.file.read(buffer)?;
        self.read += bytes as u64;
        let percent = (self.read.saturating_mul(100) / self.size).min(99);
        if percent > self.last_percent
            && (percent == 99 || self.last_update.elapsed().as_millis() >= 750)
        {
            self.last_percent = percent;
            self.last_update = Instant::now();
            let _ = self.db.with_conn(|c| {
                c.execute(
                    "UPDATE tasks SET output=output||?2 WHERE id=?1 AND status='running'",
                    rusqlite::params![self.task, format!("[progress] {percent}\n")],
                )?;
                Ok(())
            });
        }
        Ok(bytes)
    }
}

pub(super) fn run(
    command: Command,
    file: File,
    format: Format,
    postgres: bool,
    db: Database,
    task: i64,
) -> Result<()> {
    let size = file.metadata()?.len();
    ensure!(size > 0, "empty SQL archive");
    let transfer = Transfer {
        file,
        size,
        read: 0,
        last_percent: 0,
        last_update: Instant::now(),
        db,
        task,
    };
    super::super::restore_client(
        command,
        if postgres { "PostgreSQL" } else { "MySQL" },
        u64::from(postgres && !matches!(format, Format::Custom)),
        |stdin| format.copy(transfer, postgres, stdin, None),
    )
}

pub(super) async fn native_backup(
    state: &AppState,
    task: i64,
    instance: i64,
    source: &Source,
    database: &str,
) -> Result<()> {
    let archive = super::super::batch::publish(state, instance, source, database).await?;
    state.db.with_conn(|c| {
        let inserted = c.execute(
            "INSERT INTO task_archives(task_id,install_id,revision)
             SELECT id,?2,?3 FROM tasks WHERE id=?1 AND status='running'",
            rusqlite::params![task, instance, archive.revision],
        )?;
        ensure!(inserted == 1, "cannot link safety backup");
        Ok(())
    })?;
    crate::backups::jobs::append_stage(state, task, "sql_copy", &archive.name)
}
