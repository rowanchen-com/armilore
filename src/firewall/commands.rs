//! Commands shared by host detection, policy changes and the rollback timer.
use anyhow::{Result, bail, ensure};
use std::time::Duration;
use tokio::process::Command;

pub(super) async fn run_cmd(binary: &str, args: &[String]) -> Result<(bool, String)> {
    let (status, text) = command_status(binary, args).await?;
    Ok((status.success(), text))
}

pub(super) async fn command_status(
    binary: &str,
    args: &[String],
) -> Result<(std::process::ExitStatus, String)> {
    let mut cmd = Command::new(binary);
    cmd.args(args).kill_on_drop(true).env("LC_ALL", "C");
    let out = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .map_err(|_| anyhow::anyhow!("{binary} timed out"))?
        .map_err(|err| anyhow::anyhow!("failed to run {binary}: {err}"))?;
    let mut text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !err.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&err);
    }
    Ok((out.status, text))
}

pub(super) async fn apply_host_toggle(enabled: bool, manager: &str) -> Result<()> {
    let (ok, out) = match manager {
        "ufw" => {
            run_cmd(
                "ufw",
                &[
                    "--force".into(),
                    if enabled {
                        "enable".into()
                    } else {
                        "disable".into()
                    },
                ],
            )
            .await?
        }
        "firewalld" => {
            run_cmd(
                "systemctl",
                &[
                    if enabled {
                        "start".into()
                    } else {
                        "stop".into()
                    },
                    "firewalld".into(),
                ],
            )
            .await?
        }
        _ => bail!("this backend does not have a global switch"),
    };
    ensure!(ok, "firewall toggle failed: {out}");
    ensure!(
        host_enabled(manager).await? == enabled,
        "firewall did not reach requested state"
    );
    Ok(())
}

pub(super) async fn host_enabled(manager: &str) -> Result<bool> {
    let active = match manager {
        "ufw" => {
            let (ok, result) = run_cmd("ufw", &["status".into()]).await?;
            ensure!(ok, "cannot verify UFW status");
            match result.lines().next() {
                Some("Status: active") => true,
                Some("Status: inactive") => false,
                _ => bail!("unknown UFW status"),
            }
        }
        "firewalld" => {
            let (_, result) =
                run_cmd("systemctl", &["is-active".into(), "firewalld".into()]).await?;
            ensure!(
                matches!(result.as_str(), "active" | "inactive"),
                "cannot verify firewalld status"
            );
            result == "active"
        }
        _ => bail!("unsupported firewall manager"),
    };
    Ok(active)
}
