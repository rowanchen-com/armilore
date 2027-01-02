//! Control the daemon and its activation socket as one resource.
use crate::host::systemd::unit_state;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{process::Stdio, time::Duration};
use tokio::process::Command;

const SERVICE: &str = "docker.service";
const SOCKET: &str = "docker.socket";

async fn systemctl(args: &[&str]) -> Result<()> {
    let status = tokio::time::timeout(
        Duration::from_secs(60),
        Command::new("systemctl")
            .args(["--no-ask-password", "--no-pager"])
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await
    .context("Docker service operation timed out")??;
    ensure!(
        status.success(),
        "systemctl {} failed ({status})",
        args.join(" ")
    );
    Ok(())
}

pub(super) async fn status() -> Result<String> {
    unit_state(SERVICE)
        .await?
        .context("Docker service is not installed")
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceAction {
    Start,
    Stop,
    Restart,
    Reload,
}

impl ServiceAction {
    pub fn name(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Restart => "restart",
            Self::Reload => "reload",
        }
    }

    pub async fn apply(self) -> Result<String> {
        // A subsequent inventory poll must not immediately wake a stopped service.
        let stopping = matches!(self, Self::Stop);
        if stopping && unit_state(SOCKET).await?.is_some() {
            systemctl(&["stop", SERVICE, SOCKET]).await?;
            ensure!(
                unit_state(SOCKET).await?.as_deref() == Some("inactive"),
                "Docker activation socket did not stop"
            );
        } else {
            systemctl(&[self.name(), SERVICE]).await?;
        }
        let state = status().await?;
        let expected = if stopping { "inactive" } else { "active" };
        ensure!(state == expected, "Docker service did not reach {expected}");
        Ok(state)
    }
}

pub(super) struct Snapshot {
    running: bool,
    listening: bool,
}

impl Snapshot {
    pub(super) async fn capture() -> Result<Self> {
        let service = status().await?;
        ensure!(
            matches!(service.as_str(), "active" | "inactive" | "failed"),
            "Docker is changing state; try again when it has settled"
        );
        Ok(Self {
            running: service == "active",
            listening: unit_state(SOCKET).await?.as_deref() == Some("active"),
        })
    }

    pub(super) async fn restore(&self, reload_socket: bool) -> Result<()> {
        if reload_socket || !self.running {
            ServiceAction::Stop.apply().await?;
        }
        if reload_socket {
            systemctl(&["daemon-reload"]).await?;
        }
        if reload_socket && self.running && self.listening {
            // A custom unit may use fd:// without declaring Requires=docker.socket.
            systemctl(&["start", SOCKET, SERVICE]).await?;
        } else if self.running {
            ServiceAction::Restart.apply().await?;
        } else if self.listening {
            systemctl(&["start", SOCKET]).await?;
        }
        let restored = Self::capture().await?;
        ensure!(
            restored.running == self.running && restored.listening == self.listening,
            "Docker service or socket did not return to its previous state"
        );
        Ok(())
    }
}

pub(super) async fn restart(reload_socket: bool) -> Result<()> {
    if reload_socket {
        // Stop under the old loaded unit so RemoveOnStop cleans the old address.
        ServiceAction::Stop.apply().await?;
        systemctl(&["daemon-reload"]).await?;
        systemctl(&["start", SOCKET, SERVICE]).await?;
        ensure!(
            status().await? == "active" && unit_state(SOCKET).await?.as_deref() == Some("active"),
            "Docker service or socket did not start after socket update"
        );
    } else {
        ServiceAction::Restart.apply().await?;
    }
    Ok(())
}
