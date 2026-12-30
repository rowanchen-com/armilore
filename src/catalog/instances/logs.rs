//! Read logs for one installed instance, from the configured file, journal or container.
use crate::catalog::workbench;
use crate::state::AppState;
use anyhow::{Result, ensure};
use std::{fs, path::Path};

fn read_tail(path: &Path, max_bytes: usize) -> Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "not a regular log file");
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
    use tokio::io::AsyncReadExt;

    let (package, name, deployment, version): (String, String, String, String) =
        state.db.with_conn(|db| {
            Ok(db.query_row(
                "SELECT package,name,deployment,version FROM app_installs WHERE id=?1",
                [install],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?)
        })?;
    if file {
        let path = workbench::log_path(state, &package, &version, install)?;
        let text = read_tail(&path, 256 * 1024)
            .with_context(|| format!("{}: cannot read log", path.display()))?;
        return Ok(serde_json::json!({"source":path.to_string_lossy(),"text":text}));
    }
    if deployment == "container" {
        let project = format!("armilore-{name}");
        let text = crate::docker::app_logs(&project).await?;
        return Ok(serde_json::json!({"text":text,"source":project}));
    }

    let units = state
        .catalog
        .service_units(&package, install, &deployment, &version)?;
    ensure!(!units.is_empty(), "no service unit for this instance");
    let mut cmd = tokio::process::Command::new("journalctl");
    cmd.args(["--quiet", "--no-pager", "--output=short-iso", "--lines=250"]);
    for unit in &units {
        let name = unit.strip_suffix(".service").unwrap_or(unit);
        cmd.arg(format!("--unit={name}.service"));
    }
    let bytes = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        let mut child = cmd
            .kill_on_drop(true)
            .stdout(std::process::Stdio::piped())
            .spawn()?;
        let mut bytes = Vec::new();
        const LIMIT: u64 = 512 * 1024;
        child
            .stdout
            .take()
            .context("missing journal output")?
            .take(LIMIT)
            .read_to_end(&mut bytes)
            .await?;
        if bytes.len() == LIMIT as usize {
            bytes.extend_from_slice(b"\n[truncated]");
        } else {
            ensure!(
                child.wait().await?.success(),
                "cannot read the system journal"
            );
        }
        Ok::<_, anyhow::Error>(bytes)
    })
    .await
    .context("journal read timed out")??;
    Ok(serde_json::json!({"source":units.join(", "), "text":String::from_utf8_lossy(&bytes)}))
}
