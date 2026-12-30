//! Fixed, non-interactive operations from the instance's verified package.

use super::Target;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

pub(super) enum Action {
    Test,
    Reload,
    Modules,
}

impl Target {
    pub(super) async fn run(&self, state: &AppState, action: Action) -> Result<String> {
        let dir = &self.archive;
        let command = match action {
            Action::Test => "test",
            Action::Reload => "reload",
            Action::Modules => "modules",
        };
        let mut cmd = Command::new("bash");
        cmd.current_dir(dir)
            .arg("./run.sh")
            .arg(command)
            .env_clear()
            .env(
                "PATH",
                "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            )
            .env("HOME", "/root")
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .env("ARMILORE_ROOT", &state.layout.root)
            .env("ARMILORE_INSTANCE_NAME", &self.name)
            .env("ARMILORE_APP_VERSION", &self.version)
            .env("ARMILORE_WORKBENCH", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        cmd.process_group(0);
        let mut child = cmd.spawn()?;
        let mut out = child.stdout.take().context("missing output")?;
        let mut err = child.stderr.take().context("missing diagnostics")?;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let result = tokio::time::timeout(Duration::from_secs(20), async {
            tokio::try_join!(read(&mut out, &mut stdout), read(&mut err, &mut stderr))?;
            Ok::<_, anyhow::Error>(child.wait().await?)
        })
        .await;
        if !matches!(result, Ok(Ok(_))) {
            crate::tasks::stop_owned(&mut child).await?;
        }
        let status = result.with_context(|| format!("{command} timed out"))??;
        ensure!(
            status.success(),
            "{command} failed ({status}): {}",
            String::from_utf8_lossy(if stderr.is_empty() { &stdout } else { &stderr })
                .chars()
                .take(2000)
                .collect::<String>()
        );
        Ok(String::from_utf8_lossy(&stdout).into_owned())
    }
}

async fn read(pipe: impl tokio::io::AsyncRead + Unpin, data: &mut Vec<u8>) -> Result<()> {
    const LIMIT: u64 = 64 * 1024;
    pipe.take(LIMIT + 1).read_to_end(data).await?;
    ensure!(
        data.len() <= LIMIT as usize,
        "workbench output limit exceeded"
    );
    Ok(())
}
