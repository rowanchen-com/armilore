//! Use the same Docker CLI credential store as pull, push and compose.
use super::{run, run_input};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{env, path::PathBuf};

pub fn list() -> Result<Vec<String>> {
    let directory = env::var_os("DOCKER_CONFIG")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".docker")))
        .context("Docker configuration directory unavailable")?;
    let path = directory.join("config.json");
    if !path.try_exists()? {
        return Ok(Vec::new());
    }
    let config: serde_json::Value = serde_json::from_slice(&std::fs::read(path)?)?;
    let Some(auths) = config["auths"].as_object() else {
        return Ok(Vec::new());
    };
    let mut servers = auths
        .keys()
        .map(|key| match key.as_str() {
            "https://index.docker.io/v1/" => "docker.io".to_owned(),
            _ => key.clone(),
        })
        .collect::<Vec<_>>();
    servers.sort();
    servers.dedup();
    Ok(servers)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub server: String,
    pub logout: bool,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

impl Request {
    pub fn validate_server(&self) -> Result<()> {
        let (host, port) = self
            .server
            .split_once(':')
            .map_or((self.server.as_str(), None), |(h, p)| (h, Some(p)));
        ensure!(
            super::valid_name(host)
                && !host.contains('_')
                && !host.contains("..")
                && port.is_none_or(|s| s.parse::<u16>().is_ok_and(|p| p > 0)),
            "expected registry host[:port]"
        );
        Ok(())
    }

    pub async fn apply(&self) -> Result<()> {
        if self.logout {
            run(&["logout", &self.server], 20, 8192).await?;
        } else {
            ensure!(
                !self.username.trim().is_empty()
                    && self.username.len() <= 256
                    && !self.username.contains(['\r', '\n', '\0'])
                    && !self.password.is_empty()
                    && self.password.len() <= 16384
                    && !self.password.contains(['\r', '\n', '\0']),
                "invalid credentials"
            );
            run_input(
                &[
                    "login",
                    "--username",
                    &self.username,
                    "--password-stdin",
                    &self.server,
                ],
                30,
                8192,
                &self.password,
            )
            .await
            .map_err(|_| {
                anyhow::anyhow!("Docker login failed; check the registry address and credentials")
            })?;
        }
        Ok(())
    }
}
