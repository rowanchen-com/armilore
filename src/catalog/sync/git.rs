//! Git transport, origin discovery and branch input validation.
use super::DEFAULT_BRANCH;
use anyhow::{Result, ensure};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::process::Command;

const GIT_TIMEOUT: Duration = Duration::from_secs(45);

pub fn validate_repo_url(raw: &str) -> Result<String> {
    let url = raw.trim();
    if url.is_empty() {
        return Ok(String::new());
    }
    ensure!(
        url.len() <= 512 && !url.chars().any(|c| c.is_control() || c.is_whitespace()),
        "invalid repository URL"
    );
    ensure!(
        url.starts_with("https://") || url.starts_with("http://") || url.starts_with("git@"),
        "repository URL must start with https://, http://, or git@"
    );
    if let Some(remote) = url.strip_prefix("git@") {
        let (host, path) = remote.split_once(':').unwrap_or_default();
        ensure!(
            !host.is_empty()
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
                && !path.trim_matches('/').is_empty()
                && !path.contains(['?', '#', '@']),
            "expected git@host:path"
        );
    } else if let Some((_, remote)) = url.split_once("://") {
        let host = remote.split('/').next().unwrap_or_default();
        ensure!(
            !host.is_empty() && !host.contains('@') && !url.contains(['?', '#', '\\']),
            "use a repository URL without embedded credentials, query or fragment"
        );
    }
    Ok(url.to_owned())
}

pub fn validate_branch(raw: &str) -> Result<String> {
    let branch = raw.trim();
    if branch.is_empty() {
        return Ok(DEFAULT_BRANCH.to_string());
    }
    crate::ops::git::check_branch(branch)?;
    Ok(branch.to_owned())
}

pub(super) fn find_git_repo_root(catalog_dir: &Path) -> Option<&Path> {
    let repo = catalog_dir.parent()?;
    (catalog_dir.file_name()? == "apps" && repo.join(".git").is_dir()).then_some(repo)
}

/// Best-effort synchronous read of the current git remote origin URL.
pub fn detect_git_remote(catalog_dir: &Path) -> Option<String> {
    let repo = find_git_repo_root(catalog_dir)?;
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["remote", "get-url", "origin"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    validate_repo_url(&url).ok().filter(|s| !s.is_empty())
}

/// Best-effort synchronous read of the current git short HEAD commit hash.
pub fn detect_git_commit(catalog_dir: &Path) -> Option<String> {
    let repo = find_git_repo_root(catalog_dir)?;
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let commit = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if commit.is_empty() {
        None
    } else {
        Some(commit)
    }
}

pub(super) async fn run_git(repo: Option<&Path>, args: &[&str]) -> Result<(bool, String)> {
    run_with_proxy(repo, args, "").await
}

pub(super) async fn run_remote(
    state: &crate::state::AppState,
    repo: Option<&Path>,
    args: &[&str],
) -> Result<(bool, String)> {
    run_with_proxy(repo, args, &state.outbound_proxy()?).await
}

async fn run_with_proxy(repo: Option<&Path>, args: &[&str], proxy: &str) -> Result<(bool, String)> {
    let mut cmd = Command::new("git");
    if !proxy.is_empty() {
        cmd.arg("-c")
            .arg(format!("http.proxy={proxy}"))
            .env("NO_PROXY", "")
            .env("no_proxy", "");
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(dir) = repo {
        cmd.arg("-C").arg(dir);
    }
    cmd.args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let out = tokio::time::timeout(GIT_TIMEOUT, cmd.output())
        .await
        .map_err(|_| anyhow::anyhow!("git command timed out after {}s", GIT_TIMEOUT.as_secs()))?
        .map_err(|err| anyhow::anyhow!("failed to execute git: {err}"))?;

    let mut combined = String::from_utf8_lossy(&out.stdout).trim().to_string();
    // Successful plumbing commands return data. Git warnings belong on stderr,
    // never in the revision string or in the list of modified files.
    if out.status.success()
        && matches!(
            args.first().copied(),
            Some("rev-parse" | "ls-remote" | "status")
        )
    {
        return Ok((true, combined));
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !stderr.is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }
    Ok((out.status.success(), combined))
}
