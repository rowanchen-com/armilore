//! Daily per-site log rotation. Reopen through the selected Compose project
//! rather than truncating an inode which still has an active writer.
use super::{AppState, fetch_site, lock, nginx_runtime};
use crate::sites::defaults::{open_root, pinned};
use anyhow::{Result, ensure};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::time::Duration;

pub(crate) async fn rotate(state: &AppState, day: i64) -> Result<()> {
    let ids = state.db.with_conn(|c| {
        let mut stmt = c.prepare("SELECT id FROM websites WHERE custom_config='' AND json_extract(spec_json,'$.log_retention_days') BETWEEN 1 AND 365")?;
        let rows = stmt.query_map([], |r| r.get::<_, i64>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for id in ids {
        if let Err(e) = rotate_site(state, id, day).await {
            tracing::warn!(id, "could not rotate website logs: {e:#}");
        }
    }
    Ok(())
}

async fn rotate_site(state: &AppState, id: i64, day: i64) -> Result<()> {
    let _guard = lock().await;
    let Some(site) = fetch_site(state, id)? else {
        return Ok(());
    };
    let days = site.spec["log_retention_days"].as_i64().unwrap_or_default();
    if !(1..=365).contains(&days) || !site.custom_config.is_empty() {
        return Ok(());
    }
    let paths = site.paths(state)?;
    let dir = open_root(Path::new("/"), &paths.logs)?;
    let root = pinned(&dir);
    ensure!(
        dir.metadata()?.mode() & 0o022 == 0,
        "unsafe web log directory"
    );
    let mut files = Vec::new();
    for kind in ["access", "error"] {
        let name = format!("site-{id}.{kind}.log");
        let from = root.join(&name);
        let to = root.join(format!("{name}.day-{day}"));
        // Accept only our decimal day suffix. Never recurse into log entries.
        for entry in fs::read_dir(&root)? {
            let item = entry?;
            let file = item.file_name();
            if let Some(stamp) = file
                .to_str()
                .and_then(|v| v.strip_prefix(&format!("{name}.day-")))
                .and_then(|s| s.parse::<i64>().ok())
                && (1..=day - days).contains(&stamp)
                && item.file_type()?.is_file()
            {
                fs::remove_file(item.path())?;
            }
        }
        let m = match fs::symlink_metadata(&from) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            result => result?,
        };
        ensure!(m.is_file() && m.nlink() == 1, "invalid website log");
        let today = m
            .created()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .is_some_and(|age| age.as_secs() / 86400 == day as u64);
        if m.len() > 0 && !today && !to.try_exists()? {
            files.push((from, to));
        }
    }
    if files.is_empty() {
        return Ok(());
    }
    let runtime = nginx_runtime(&paths).await.map_err(anyhow::Error::msg)?;
    let mut moved = Vec::new();
    let result = async {
        for (from, to) in files {
            crate::ops::rename_exclusive(&from, &to)?;
            moved.push((from, to));
        }
        let status = tokio::time::timeout(
            Duration::from_secs(15),
            runtime.command().args(["-s", "reopen"]).output(),
        )
        .await??;
        ensure!(status.status.success(), "log reopen failed");
        Ok(())
    }
    .await;
    if result.is_err() {
        for (from, to) in moved {
            if let Err(e) = crate::ops::rename_exclusive(&to, &from) {
                tracing::warn!(id, "cannot restore website log: {e}");
            }
        }
    }
    result
}
