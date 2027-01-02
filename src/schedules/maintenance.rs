//! Administrative schedules keep script bodies out of list responses, command
//! arguments and the task ledger. Only explicit output is written to history.
use crate::{config::Layout, credentials::Store};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

pub(crate) fn payload(conn: &Connection, id: i64, revision: i64) -> Result<String> {
    Ok(conn.query_row(
        "SELECT p.payload FROM schedule_scripts p JOIN schedules s ON s.id=p.schedule_id
        WHERE s.id=?1 AND s.action='shell' AND s.revision=?2",
        params![id, revision],
        |r| r.get(0),
    )?)
}

pub(crate) fn script(layout: &Layout, id: i64, encrypted: &str) -> Result<String> {
    Store::Schedule.open(layout, id, "shell", encrypted)
}

pub(crate) fn save(c: &Connection, layout: &Layout, id: i64, body: Option<&str>) -> Result<()> {
    if let Some(body) = body {
        ensure!(
            !body.trim().is_empty() && body.len() <= 65536 && !body.contains('\0'),
            "provide a non-empty script up to 64 KiB"
        );
        let encrypted = Store::Schedule.seal(layout, id, "shell", &body.replace("\r\n", "\n"))?;
        c.execute("INSERT INTO schedule_scripts(schedule_id,payload) VALUES(?1,?2) ON CONFLICT(schedule_id) DO UPDATE SET payload=excluded.payload",params![id,encrypted])?;
    } else {
        c.execute("DELETE FROM schedule_scripts WHERE schedule_id=?1", [id])?;
    }
    Ok(())
}

async fn drain(
    mut pipe: impl AsyncRead + Unpin,
    live: Option<(&crate::db::Database, i64)>,
) -> std::io::Result<String> {
    const LIMIT: usize = 65536;
    let mut buf = [0; 8192];
    let mut output = Vec::new();
    let mut truncated = false;
    let mut sent = 0;
    let mut last = std::time::Instant::now();
    loop {
        let n = pipe.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        let take = n.min(LIMIT - output.len());
        truncated |= n > take;
        output.extend_from_slice(&buf[..take]);
        if let Some((db, id)) = live
            && take > 0
            && (sent == 0
                || last.elapsed() >= Duration::from_millis(250)
                || output.len() - sent >= 4096)
        {
            let chunk = String::from_utf8_lossy(&output[sent..]);
            if !chunk.ends_with('\u{fffd}') && crate::tasks::journal::append(db, id, &chunk).is_ok()
            {
                sent = output.len();
                last = std::time::Instant::now();
            }
        }
    }
    let mut output = String::from_utf8_lossy(&output[sent..]).into_owned();
    if truncated {
        output.push_str("\n[output truncated]\n");
    }
    Ok(output)
}

pub(super) async fn run(layout: &Layout, id: i64, encrypted: String) -> Result<String> {
    let body = script(layout, id, &encrypted)?;
    execute(body, None).await
}

pub(crate) async fn execute(
    body: String,
    live: Option<(&crate::db::Database, i64)>,
) -> Result<String> {
    let mut child = tokio::process::Command::new("/bin/bash")
        .args(["--noprofile", "--norc", "-s"])
        .env_clear()
        .env(
            "PATH",
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        )
        .env("HOME", "/root")
        .env("LANG", "C.UTF-8")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .kill_on_drop(true)
        .spawn()?;
    let mut stdin = child.stdin.take().context("missing shell input")?;
    let stdout = child.stdout.take().context("missing shell output")?;
    let stderr = child.stderr.take().context("missing shell error stream")?;
    let deadline = tokio::time::timeout(Duration::from_secs(1800), async {
        let write = async move {
            let sent = stdin.write_all(body.as_bytes()).await;
            drop(stdin);
            sent
        };
        let (sent, out, err) = tokio::join!(write, drain(stdout, live), drain(stderr, live));
        let status = child.wait().await?;
        let output = format!("{}\n{}", out?, err?);
        ensure!(status.success(), "{status}\n{output}");
        sent?;
        Ok(output)
    })
    .await;
    if let Ok(result) = deadline {
        return result;
    }
    if let Some(pid) = child.id().filter(|p| *p > 1) {
        // SAFETY: this child leads its own group and has not been reaped.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    let _ = child.wait().await;
    anyhow::bail!("shell job exceeded 30 minutes")
}

pub(super) fn cleanup(dir: &Path, days: i64) -> Result<String> {
    ensure!((1..=365).contains(&days), "invalid daily log retention");
    ensure!(
        !dir.is_symlink() && dir.is_dir(),
        "invalid panel logs directory"
    );
    let current = crate::logging::daily_log_name();
    let mut deleted = 0;
    for row in std::fs::read_dir(dir)? {
        let entry = row?;
        let filename = entry.file_name();
        let Some(name) = filename.to_str() else {
            continue;
        };
        let Some(date) = name
            .strip_prefix("armilore-")
            .and_then(|s| s.strip_suffix(".log"))
        else {
            continue;
        };
        if name == current
            || date.len() != 10
            || date.parse::<jiff::civil::Date>().is_err()
            || !entry.file_type()?.is_file()
        {
            continue;
        }
        let age = entry.metadata()?.modified()?.elapsed().unwrap_or_default();
        if age >= Duration::from_secs(days as u64 * 86400) {
            std::fs::remove_file(entry.path())?;
            deleted += 1;
        }
    }
    Ok(format!("Removed {deleted} expired panel log files"))
}
