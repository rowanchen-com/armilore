//! Read logs for one installed instance from its bind mount or Compose project.
use crate::catalog::workbench;
use crate::state::AppState;
use anyhow::{Result, ensure};
use std::{fs, path::Path};

pub(in crate::catalog) fn read_tail(path: &Path, max_bytes: usize) -> Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.nlink() == 1,
        "not a regular log file"
    );
    let size = meta.len();
    file.seek(SeekFrom::Start(size.saturating_sub(max_bytes as u64)))?;
    let mut data = Vec::new();
    file.take(max_bytes as u64).read_to_end(&mut data)?;
    Ok(String::from_utf8_lossy(&data).into_owned())
}

pub(crate) async fn runtime_logs(
    state: &AppState,
    install: i64,
    file: bool,
) -> Result<serde_json::Value> {
    use anyhow::Context;
    let (package, name, version): (String, String, String) = state.db.with_conn(|db| {
        db.query_row(
            "SELECT package,name,version FROM app_installs WHERE id=?1 AND deployment='container'",
            [install],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .context("Compose instance not found")
    })?;
    if file {
        let _app = crate::ops::lock_resource(&format!("app:{package}")).await;
        let _checkout = crate::catalog::checkout_lock().read().await;
        let path = workbench::log_path(state, &package, &version, install)?;
        let text = read_tail(&path, 256 * 1024)
            .with_context(|| format!("{}: cannot read log", path.display()))?;
        return Ok(serde_json::json!({"source":path.to_string_lossy(),"text":text}));
    }
    ensure!(
        crate::docker::project_name(&name),
        "invalid Compose instance"
    );
    let project = format!("armilore-{name}");
    let text = crate::docker::app_logs(&project).await?;
    Ok(serde_json::json!({"text":text,"source":project}))
}
