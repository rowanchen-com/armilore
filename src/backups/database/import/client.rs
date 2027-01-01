use super::stream::Format;
use crate::db::Database;
use anyhow::{Result, ensure};
use std::{
    fs::File,
    io::{self, Read},
    process::Command,
    time::Instant,
};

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
