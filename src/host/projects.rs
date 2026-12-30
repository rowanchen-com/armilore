//! A web project is a managed service with a loopback endpoint and a stable identity.
//! Its metadata travels with the unit, including when its configuration rolls back.
pub(crate) mod git;
mod health;
mod links;
pub(crate) use health::{Health, check_endpoint, probe, wait_until_ready};
pub(crate) use links::{
    Binding, Target, check_executable, inventory_links, linked_sites, origin, resolve,
};

use super::{daemons, run_host};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::fs;

const METADATA: &str = "X-Armilore-Project=";
const ENVIRONMENT: &str = "Environment=HOST=127.0.0.1 PORT=";

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Settings {
    pub port: u16,
    pub health_path: String,
}

#[derive(Deserialize, Serialize, Clone)]
pub(crate) struct Project {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<links::Origin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git: Option<git::Revision>,
    pub dynamic_user: bool,
    pub settings: Settings,
}

impl Settings {
    fn validate(&self) -> Result<()> {
        ensure!(self.port > 0, "a project needs an HTTP port");
        let path = &self.health_path;
        ensure!(
            path.starts_with('/')
                && !path.contains("//")
                && path.len() <= 256
                && path
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/._-~".contains(&c))
                && !path.split('/').any(|part| matches!(part, "." | "..")),
            "use a local HTTP health path without query parameters"
        );
        Ok(())
    }
    // Check before fetching a Git tree and again before writing a unit. A
    // socket bind checks other system services too without starting a listener.
    pub(crate) async fn check_resources(
        &self,
        state: &AppState,
        name: &str,
        user: &str,
        previous: Option<&Project>,
    ) -> Result<()> {
        self.validate()?;
        if !user.is_empty() {
            ensure!(
                user.len() <= 64
                    && user
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c)),
                "invalid project account"
            );
            let (ok, uid) = run_host("id", &["-u", "--", user]).await?;
            ensure!(
                ok && uid.parse::<u32>().is_ok_and(|uid| uid != 0),
                "choose a non-root project account or leave it empty"
            );
        }
        if let Some(previous) = previous
            && previous.settings.port != self.port
        {
            ensure!(
                linked_sites(state, previous)?.is_empty(),
                "switch the linked websites before changing the project port"
            );
        }
        for other in daemons::inventory()?.into_keys() {
            if other != name
                && let Some(project) = Project::read(&daemons::definition_text(&other)?)?
            {
                ensure!(
                    project.settings.port != self.port,
                    "port {} belongs to project {other}",
                    self.port
                );
            }
        }

        if previous.is_none_or(|p| p.settings.port != self.port) {
            let socket = tokio::net::TcpSocket::new_v4()?;
            socket.set_reuseaddr(true)?;
            socket
                .bind((std::net::Ipv4Addr::LOCALHOST, self.port).into())
                .map_err(|err| match err.kind() {
                    std::io::ErrorKind::AddrInUse => {
                        anyhow::anyhow!("project port is already in use")
                    }
                    _ => anyhow::anyhow!("cannot bind project port {}: {err}", self.port),
                })?;
        }
        Ok(())
    }
}

impl Project {
    pub fn read(raw: &str) -> Result<Option<Self>> {
        let mut entries = raw
            .lines()
            .filter_map(|line| line.trim().strip_prefix(METADATA));
        let Some(entry) = entries.next() else {
            return Ok(None);
        };
        ensure!(entries.next().is_none(), "duplicate project metadata");
        let item: Self = serde_json::from_str(entry).context("invalid project metadata")?;
        item.settings.validate()?;
        ensure!(
            item.id.len() == 32 && item.id.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid project identity"
        );
        Ok(Some(item))
    }

    pub async fn configure(
        state: &AppState,
        name: &str,
        settings: Settings,
        previous: Option<&Self>,
        user: &str,
        exec: &str,
        workdir: &str,
    ) -> Result<Self> {
        settings
            .check_resources(state, name, user, previous)
            .await?;
        ensure!(
            workdir.starts_with('/')
                && !workdir.contains('%')
                && fs::metadata(workdir).is_ok_and(|m| m.is_dir()),
            "choose an existing project directory"
        );
        links::check_executable(exec, None)?;
        Ok(Self {
            id: previous
                .map(|v| v.id.clone())
                .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string()),
            origin: previous.and_then(|item| item.origin.clone()),
            git: previous.and_then(|item| item.git.clone()),
            dynamic_user: user.is_empty(),
            settings,
        })
    }

    pub fn account(&self, requested: &str) -> String {
        if self.dynamic_user {
            format!("arm-prj-{}", &self.id[..20])
        } else {
            requested.to_owned()
        }
    }

    pub fn upstream(&self) -> String {
        format!("http://127.0.0.1:{}", self.settings.port)
    }

    /// Keep unrelated directives, including operator-provided EnvironmentFile entries.
    pub fn install_in_unit(&self, raw: &str) -> Result<String> {
        let mut result = String::with_capacity(raw.len() + 384);
        let mut section = "";
        for line in raw.lines() {
            let text = line.trim();
            if text.starts_with('[') {
                section = text;
            }
            if section == "[Unit]" && text.starts_with(METADATA) {
                continue;
            }
            if section == "[Service]"
                && (text.starts_with(ENVIRONMENT)
                    || matches!(
                        text.split_once('=').map(|(key, _)| key.trim()),
                        Some(
                            "Type"
                                | "DynamicUser"
                                | "NoNewPrivileges"
                                | "PrivateTmp"
                                | "StateDirectory"
                        )
                    ))
            {
                continue;
            }
            result.push_str(line);
            result.push('\n');
            if text == "[Unit]" {
                result.push_str(&format!("{METADATA}{}\n", serde_json::to_string(self)?));
            } else if text == "[Service]" {
                result.push_str("Type=exec\nNoNewPrivileges=yes\nPrivateTmp=yes\n");
                if self.dynamic_user {
                    result.push_str("DynamicUser=yes\n");
                }
                result.push_str(&format!(
                    "StateDirectory=armilore-project-{}\n{ENVIRONMENT}{}\n",
                    self.id, self.settings.port
                ));
            }
        }
        Ok(result)
    }
}
