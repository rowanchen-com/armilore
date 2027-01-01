//! Public Git releases are resolved first. A branch advancing after review
//! never changes what is installed. The runtime receives only tracked files.
mod recovery;
mod sandbox;
pub(crate) use recovery::resume_interrupted;
mod tree;

use crate::{http_client, ops, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, time::Duration};
pub(crate) use tree::Release;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Repository {
    url: String,
    branch: String,
    #[serde(default)]
    subdirectory: String,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Revision {
    pub url: String,
    pub branch: String,
    pub commit: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub subdirectory: String,
}

fn check_subdirectory(path: &str) -> Result<()> {
    ensure!(
        path.is_empty()
            || (path.len() <= 256
                && path.split('/').all(|part| {
                    !part.is_empty()
                        && !matches!(part, "." | "..")
                        && !part.eq_ignore_ascii_case(".git")
                })
                && !path.contains(['\\', '$', '%', ':'])
                && !path.chars().any(char::is_control)),
        "invalid repository subdirectory"
    );
    Ok(())
}

async fn session(url: &str, branch: &str) -> Result<sandbox::Session> {
    ops::git::check_branch(branch)?;
    let endpoint = http_client::public_endpoint(url)?;
    let hostname = endpoint.domain().context("use the public Git host name")?;
    ensure!(
        endpoint.scheme() == "https"
            && url.len() <= 512
            && endpoint.as_str() == url
            && endpoint.query().is_none()
            && !url.contains(['@', '%', '$'])
            && !endpoint.path().trim_matches('/').is_empty(),
        "use a public HTTPS repository URL without credentials or query parameters"
    );
    let address = tokio::time::timeout(
        Duration::from_secs(5),
        http_client::public_address(hostname, endpoint.port().unwrap_or(443)),
    )
    .await
    .context("Git host lookup timed out")??;
    sandbox::Session::new(hostname, address)
}

fn valid_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|c| c.is_ascii_hexdigit())
}

impl Repository {
    pub async fn resolve(self) -> Result<Revision> {
        check_subdirectory(&self.subdirectory)?;
        let git = session(&self.url, &self.branch).await?;
        let reference = format!("refs/heads/{}", self.branch);
        let line = git.lookup(&self.url, &reference).await?;
        let (commit, remote) = line.split_once('\t').context("missing Git branch")?;
        ensure!(
            valid_id(commit) && remote == reference,
            "invalid Git branch response"
        );
        Ok(Revision {
            url: self.url,
            branch: self.branch,
            commit: commit.to_owned(),
            subdirectory: self.subdirectory,
        })
    }
}

impl Revision {
    pub fn destination(&self, state: &AppState, name: &str) -> Result<PathBuf> {
        ensure!(valid_id(&self.commit), "invalid Git commit");
        check_subdirectory(&self.subdirectory)?;
        let name = crate::host::daemons::valid_daemon_name(name)?;
        Ok(state
            .layout
            .docker_dir
            .join("projects")
            .join(format!("{name}-{}", &self.commit[..12])))
    }

    pub async fn prepare(
        &self,
        state: &AppState,
        name: &str,
        task: i64,
        control: &mut crate::tasks::Control,
    ) -> Result<Release> {
        let target = self.destination(state, name)?;
        ensure!(
            !target.try_exists()? && !target.is_symlink(),
            "release directory already exists"
        );
        let git = tokio::select! {
            _ = control.requested() => return Err(crate::tasks::Cancelled.into()),
            worker = session(&self.url, &self.branch) => worker?,
        };
        recovery::record(&state.db, task, &git, None)?;
        git.checkout(self, control).await?;
        crate::tasks::journal::append(&state.db, task, "[release stage]\n[progress] 55\n")?;
        let db = state.db.clone();
        tokio::task::spawn_blocking(move || tree::stage(git, target, task, db)).await?
    }
}
