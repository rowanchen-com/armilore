//! Git ref validation shared by the store and project releases.
use anyhow::{Result, ensure};

pub(crate) fn check_branch(branch: &str) -> Result<()> {
    ensure!(
        branch.len() <= 128
            && !branch.starts_with('-')
            && !branch.contains("..")
            && !branch.ends_with('.')
            && branch
                .split('/')
                .all(|part| !part.is_empty() && !part.starts_with('.') && !part.ends_with(".lock"))
            && branch
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/')),
        "invalid git branch name"
    );
    Ok(())
}
