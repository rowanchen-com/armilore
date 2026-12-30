//! Run the archive reader with a bounded listing and a cancellable process
//! group. Keep diagnostics out of task history: member names are untrusted.
use crate::{files, ops};
use anyhow::{Context, Result, ensure};
use std::os::unix::process::CommandExt;
use std::{
    fs,
    io::{self, Read},
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const LIST_LIMIT: u64 = 4 * 1024 * 1024;

fn stop(child: &mut Child) {
    if let Ok(pid) = i32::try_from(child.id())
        && pid > 1
    {
        // SAFETY: the child is the leader of a new process group and has not
        // been reaped. Include compressor helpers before removing the stage.
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn wait(child: &mut Child, dest: Option<&Path>, check: &dyn Fn() -> Result<()>) -> Result<()> {
    let started = Instant::now();
    loop {
        check()?;
        if started.elapsed() > Duration::from_secs(3600) {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "archive reader timed out").into());
        }
        if let Some(dir) = dest {
            ensure!(
                ops::archive_space(dir, 0)?.sufficient,
                io::Error::new(io::ErrorKind::StorageFull, "insufficient extraction space")
            );
        }
        if let Some(status) = child.try_wait()? {
            ensure!(status.success(), "cannot process archive");
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(
            if started.elapsed().as_millis() < 100 {
                10
            } else {
                100
            },
        ));
    }
}

pub(super) fn open_checked(archive: &Path, expected: &fs::Metadata) -> Result<fs::File> {
    let file = files::open_regular(archive)?;
    ensure!(
        ops::metadata_unchanged(expected, &file.metadata()?)?,
        files::RevisionConflict
    );
    Ok(file)
}

pub(super) fn run(
    tool: &str,
    flags: &str,
    archive: &Path,
    expected: &fs::Metadata,
    dest: Option<&Path>,
    check: &dyn Fn() -> Result<()>,
) -> Result<String> {
    check()?;
    let input = open_checked(archive, expected)?;
    let mut cmd = Command::new(tool);
    cmd.env_remove("TAR_OPTIONS")
        .env("LC_ALL", "C.UTF-8")
        .arg(flags);
    // Pin the opened file for the complete invocation. A path replaced
    // during extraction must not switch the reader to a different archive.
    cmd.process_group(0).stdin(input).arg("/proc/self/fd/0");
    if let Some(folder) = dest {
        cmd.current_dir(folder)
            .args(["--no-same-owner", "--no-same-permissions"])
            .stdout(Stdio::null());
    } else {
        cmd.stdout(Stdio::piped());
    }
    let mut child = cmd
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("cannot start {tool}"))?;
    std::thread::scope(|scope| -> Result<String> {
        let reader = if let Some(out) = child.stdout.take() {
            let thread =
                std::thread::Builder::new().spawn_scoped(scope, move || -> io::Result<Vec<u8>> {
                    let mut data = Vec::new();
                    out.take(LIST_LIMIT + 1).read_to_end(&mut data)?;
                    Ok(data)
                });
            match thread {
                Ok(reader) => Some(reader),
                Err(e) => {
                    stop(&mut child);
                    return Err(e.into());
                }
            }
        } else {
            None
        };
        let result = wait(&mut child, dest, check);
        if result.is_err() && !matches!(child.try_wait(), Ok(Some(_))) {
            stop(&mut child);
        }
        let data = if let Some(reader) = reader {
            let bytes = reader
                .join()
                .map_err(|_| anyhow::anyhow!("archive listing worker stopped"))??;
            ensure!(
                bytes.len() as u64 <= LIST_LIMIT,
                "archive file list is too large"
            );
            bytes
        } else {
            Vec::new()
        };
        result?;
        Ok(String::from_utf8(data)?)
    })
}
