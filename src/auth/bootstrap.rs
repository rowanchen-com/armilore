//! Shared first-install path for the installer and a directly started server.
use super::{ensure_admin_user, validate_username};
use crate::config::{Layout, random_alnum};
use crate::db::Database;
use anyhow::{Result, ensure};
use std::io::{BufRead, BufReader, Write};

/// A later administrator changing their password must not remove the first
/// administrator's credentials. The first line identifies the file owner.
pub(crate) fn forget(layout: &Layout, username: &str) {
    let path = layout.initial_login_path();
    if path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 512)
        && let Ok(file) = crate::ops::reader::open(&path)
        && let Some(Ok(owner)) = BufReader::new(file).lines().next()
        && owner == username
        && let Err(err) = std::fs::remove_file(path)
    {
        tracing::warn!("cannot remove stale initial login file: {err}");
    }
}

pub(crate) fn initialize(
    layout: &Layout,
    db: &Database,
    username: &str,
    password: &str,
) -> Result<()> {
    validate_username(username)?;
    let insert = |secret: &str| -> Result<()> {
        ensure!(
            ensure_admin_user(db, username, secret)?,
            "an administrator already exists"
        );
        Ok(())
    };
    if !password.is_empty() {
        return insert(password);
    }

    let path = layout.initial_login_path();
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let password = random_alnum(24);
    let mut file = options.open(&path)?;
    let result = (|| -> Result<()> {
        writeln!(file, "{username}\n{password}")?;
        file.sync_all()?;
        insert(&password)
    })();
    drop(file);
    if result.is_err() {
        std::fs::remove_file(path)?;
    }
    result
}
