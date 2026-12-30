//! Tee log writer that mirrors `tracing` events to stdout and daily files under
//! `<root>/panel/logs/armilore-YYYY-MM-DD.log` once the data layout is initialized.

use jiff::ZonedDateTime;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};
use tracing_subscriber::fmt::MakeWriter;

static LOGS_DIR: OnceLock<RwLock<Option<PathBuf>>> = OnceLock::new();

pub(crate) fn daily_log_name() -> String {
    format!("armilore-{}.log", ZonedDateTime::now().date())
}

fn slot() -> &'static RwLock<Option<PathBuf>> {
    LOGS_DIR.get_or_init(|| RwLock::new(None))
}

/// Attaches the panel logs directory (`<root>/panel/logs`) so all subsequent `tracing`
/// output is persisted to daily rotated files `armilore-YYYY-MM-DD.log`.
pub fn attach_logs_dir(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut guard) = slot().write() {
        *guard = Some(dir);
    }
}

#[derive(Clone, Copy)]
pub struct PanelLogMakeWriter;

pub struct PanelLogWriter {
    buf: Vec<u8>,
}

impl<'a> MakeWriter<'a> for PanelLogMakeWriter {
    type Writer = PanelLogWriter;

    fn make_writer(&'a self) -> Self::Writer {
        PanelLogWriter {
            buf: Vec::with_capacity(256),
        }
    }
}

impl Write for PanelLogWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for PanelLogWriter {
    fn drop(&mut self) {
        if self.buf.is_empty() {
            return;
        }
        let mut stdout = io::stdout().lock();
        let _ = stdout.write_all(&self.buf);
        let _ = stdout.flush();
        drop(stdout);

        let dir = slot().read().ok().and_then(|g| g.clone());
        if let Some(dir) = dir {
            let path = dir.join(daily_log_name());
            if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
                let _ = file.write_all(&self.buf);
            }
        }
    }
}
