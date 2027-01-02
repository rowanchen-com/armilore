//! Fixed, non-interactive operations from the instance's verified package.

use super::Target;
use crate::catalog::runner::{RECOVERY_TIMEOUT, request_recovery};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

pub(super) enum Action {
    Test,
    Reload,
}

impl Target {
    pub(super) async fn run(&self, state: &AppState, action: Action) -> Result<()> {
        let command = match action {
            Action::Test => "test",
            Action::Reload => "reload",
        };
        self.invoke(state, command, &[]).await.map(|_| ())
    }

    pub(super) async fn invoke(
        &self,
        state: &AppState,
        command: &'static str,
        flags: &[(&str, bool)],
    ) -> Result<Vec<u8>> {
        let dir = &self.archive;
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
            .env("ARMILORE_CONTAINER_NAME", &self.container_name)
            .env("ARMILORE_APP_VERSION", &self.version)
            .env("ARMILORE_WORKBENCH", "1")
            .envs(
                flags
                    .iter()
                    .map(|&(key, flag)| (key, if flag { "1" } else { "0" })),
            )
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
        let guarded = command == "https-guard-set";
        let seconds = if guarded { 60 } else { 20 };
        let group = child.id();
        let mut execution = Box::pin(async {
            tokio::try_join!(read(&mut out, &mut stdout), read(&mut err, &mut stderr))?;
            Ok::<_, anyhow::Error>(child.wait().await?)
        });
        let mut result = tokio::time::timeout(Duration::from_secs(seconds), &mut execution).await;
        if result.is_err() && guarded && request_recovery(group) {
            // Continue draining both pipes while the recipe restores the old
            // config and waits for nginx to adopt it, just as lifecycle tasks do.
            result = tokio::time::timeout(RECOVERY_TIMEOUT, &mut execution).await;
        }
        drop(execution);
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
        Ok(stdout)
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
