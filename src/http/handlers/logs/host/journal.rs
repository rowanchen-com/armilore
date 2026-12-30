//! Page the journal newest-first, inclusive of the first unconsumed entry.
//! The first cursor also anchors a page when navigating back to it.
use super::{HostLogItem, HostLogsQuery};
use crate::http::error::{ApiError, ApiResult, ok_json};
use anyhow::{Context, Result, bail};
use jiff::{Timestamp, tz::TimeZone};
use serde::Serialize;
use serde_json::Value;
use std::{collections::BTreeSet, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::{ChildStdout, Command},
    sync::OnceCell,
};

const PRIORITIES: [&str; 8] = [
    "emerg", "alert", "crit", "error", "warning", "notice", "info", "debug",
];
// A sparse text search can stop before filling a page. Provide the exact
// continuation instead of reporting a false total or scanning the entire disk.
const SEARCH_WINDOW: usize = 1000;
const PAGE_BYTES: usize = 1024 * 1024;

#[derive(Serialize)]
struct JournalPage {
    available: bool,
    backend: &'static str,
    version: &'static str,
    page: usize,
    page_size: usize,
    anchor: i64,
    cursor: Option<String>,
    next_cursor: Option<String>,
    scanned: usize,
    services: BTreeSet<String>,
    items: Vec<HostLogItem>,
}

async fn version() -> Result<&'static str> {
    static VERSION: OnceCell<String> = OnceCell::const_new();
    let text = VERSION
        .get_or_try_init(|| async {
            crate::ops::bounded_output(Command::new("journalctl").arg("--version"), 4).await
        })
        .await?;
    Ok(text.lines().next().unwrap_or("systemd"))
}

pub(super) async fn page(q: HostLogsQuery, page: usize, page_size: usize) -> ApiResult {
    let cursor = q.cursor.as_deref().filter(|s| !s.is_empty());
    if cursor.is_some_and(|s| s.len() > 2048 || s.chars().any(char::is_control)) {
        return Err(ApiError::bad_request("invalid journal cursor"));
    }
    let now = Timestamp::now().as_second();
    let fixed = match (q.from, q.until) {
        (None, None) => None,
        (Some(start), Some(end))
            if q.since.is_empty() && start > 0 && start <= end && end <= now =>
        {
            Some((start, end))
        }
        _ => return Err(ApiError::bad_request("invalid log time range")),
    };
    let anchor = match fixed {
        Some((_, end)) => end,
        None if cursor.is_some() => q.anchor.unwrap_or(now).clamp(0, now),
        None => now,
    };
    let hours = match q.since.trim() {
        "1h" => 1,
        "6h" => 6,
        "24h" => 24,
        "7d" => 168,
        "" => 0,
        _ => return Err(ApiError::bad_request("invalid log time range")),
    };
    let cutoff = if let Some((start, _)) = fixed {
        start
    } else if hours == 0 {
        0
    } else {
        (anchor - hours * 3600).max(0)
    };
    let mut cmd = Command::new("journalctl");
    cmd.args([
        "--no-pager",
        "--quiet",
        "--reverse",
        "--output=json",
        "--all",
        "--output-fields=PRIORITY,MESSAGE,_SYSTEMD_UNIT,UNIT,OBJECT_SYSTEMD_UNIT,COREDUMP_UNIT,SYSLOG_IDENTIFIER",
    ]);
    if let Some(start) = cursor {
        // journalctl rejects --since together with a cursor. The reader enforces
        // the original lower bound on every continuation.
        cmd.arg(format!("--cursor={start}"));
    } else if cutoff > 0 {
        cmd.arg(format!("--since=@{cutoff}"));
        // Task timestamps have second precision. Include the entire final second.
        if fixed.is_some() {
            cmd.arg(format!("--until=@{anchor}.999999"));
        }
    }
    let priority = q.priority.trim();
    if !priority.is_empty() {
        let p = PRIORITIES
            .iter()
            .position(|s| *s == priority)
            .ok_or_else(|| ApiError::bad_request("invalid log priority"))?;
        cmd.arg(format!("--priority={p}..{p}"));
    }
    let needle = q.search.trim().to_lowercase();
    let window = if needle.is_empty() {
        page_size
    } else {
        SEARCH_WINDOW
    };
    cmd.arg(format!("--lines={}", window + 1));
    let service = q.service.trim();
    if !service.is_empty() {
        if service.len() > 255 || service.chars().any(char::is_control) {
            return Err(ApiError::bad_request("invalid service name"));
        }
        // A service can fail before spawning a process. Include manager
        // messages for that unit, not just the process's stdout and stderr.
        if service.ends_with(".service") && !service.contains(['*', '?', '[', ']']) {
            cmd.arg(format!("--unit={service}"));
        } else {
            if service.contains('.') {
                cmd.arg(format!("_SYSTEMD_UNIT={service}")).arg("+");
            }
            cmd.arg(format!("SYSLOG_IDENTIFIER={service}"));
        }
    }
    let version = version().await;
    let mut result = JournalPage {
        available: version.is_ok(),
        backend: "journalctl",
        version: version.unwrap_or(""),
        page,
        page_size,
        anchor,
        cursor: None,
        next_cursor: None,
        scanned: 0,
        services: BTreeSet::new(),
        items: Vec::with_capacity(page_size),
    };
    if result.available {
        tokio::time::timeout(
            Duration::from_secs(10),
            read(cmd, &mut result, &needle, cutoff, window),
        )
        .await
        .map_err(|_| ApiError::internal("journalctl timed out"))??;
    }
    ok_json(result)
}

async fn read(
    mut command: Command,
    result: &mut JournalPage,
    needle: &str,
    cutoff: i64,
    window: usize,
) -> Result<()> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let stdout = child.stdout.take().context("missing journal output")?;
    let stderr = child.stderr.take().context("missing journal diagnostics")?;
    let scan = async {
        let stopped = read_page(stdout, result, needle, cutoff, window).await?;
        if stopped {
            // The page or time range can end before journalctl reaches --lines.
            let _ = child.start_kill();
        }
        Ok::<_, anyhow::Error>((child.wait().await?, stopped))
    };
    let diagnostic = async move {
        let mut bytes = Vec::new();
        stderr.take(4096).read_to_end(&mut bytes).await?;
        Ok::<_, anyhow::Error>(String::from_utf8_lossy(&bytes).trim().to_owned())
    };
    let ((status, stopped), detail) = tokio::try_join!(scan, diagnostic)?;
    if !status.success() && !stopped {
        bail!("journalctl {status} {detail}");
    }
    Ok(())
}

async fn read_page(
    stdout: ChildStdout,
    page: &mut JournalPage,
    needle: &str,
    cutoff: i64,
    window: usize,
) -> Result<bool> {
    let mut lines = BufReader::new(stdout).lines();
    let zone = TimeZone::system();
    let mut size = 0;
    while let Some(line) = lines.next_line().await? {
        if line.is_empty() {
            continue;
        }
        let mut entry: Value = serde_json::from_str(&line)?;
        let time = entry["__REALTIME_TIMESTAMP"]
            .as_str()
            .context("missing journal timestamp")?
            .parse::<i64>()?;
        let time = Timestamp::from_microsecond(time)?;
        if time.as_second() > page.anchor {
            continue;
        }
        if time.as_second() < cutoff {
            return Ok(true);
        }
        let cursor = entry["__CURSOR"]
            .as_str()
            .context("missing journal cursor")?;
        if page.scanned == window
            || page.items.len() == page.page_size
            || (size >= PAGE_BYTES && !page.items.is_empty())
        {
            page.next_cursor = Some(cursor.to_owned());
            return Ok(true);
        }
        if page.cursor.is_none() {
            page.cursor = Some(cursor.to_owned());
        }
        page.scanned += 1;
        let service = entry["UNIT"]
            .as_str()
            .or_else(|| entry["OBJECT_SYSTEMD_UNIT"].as_str())
            .or_else(|| entry["COREDUMP_UNIT"].as_str())
            .or_else(|| entry["_SYSTEMD_UNIT"].as_str())
            .or_else(|| entry["SYSLOG_IDENTIFIER"].as_str())
            .unwrap_or("system")
            .to_owned();
        page.services.insert(service.clone());
        let priority = entry["PRIORITY"]
            .as_str()
            .and_then(|n| n.parse::<usize>().ok())
            .and_then(|p| PRIORITIES.get(p))
            .copied()
            .unwrap_or("info");
        let message = match entry["MESSAGE"].take() {
            Value::String(s) => s,
            Value::Array(arr) => {
                let bytes: Vec<_> = arr
                    .iter()
                    .filter_map(Value::as_u64)
                    .filter_map(|n| u8::try_from(n).ok())
                    .collect();
                String::from_utf8_lossy(&bytes).into_owned()
            }
            _ => String::new(),
        };
        if !needle.is_empty()
            && !message.to_lowercase().contains(needle)
            && !service.to_lowercase().contains(needle)
        {
            continue;
        }
        size += message.len();
        page.items.push(HostLogItem {
            timestamp: time.as_second(),
            time: zone
                .to_datetime(time)
                .strftime("%Y-%m-%d %H:%M:%S")
                .to_string(),
            priority: priority.to_owned(),
            service,
            message,
        });
    }
    Ok(false)
}
