//! Serialize unit definition changes with the system resource lock at the caller.
use super::{
    definition::{Definition, Limits, patch_service_limits},
    directory, unit,
};
use crate::host::{
    checked_host,
    projects::{self, Project},
    run_host,
};
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use std::{fs, path::Path};

pub(crate) enum Edit {
    Definition(Box<Definition>),
    Limits(Limits),
}

fn read_version(path: &Path, expected: &str) -> Result<String> {
    ensure!(path.symlink_metadata()?.is_file(), "invalid unit");
    let raw = crate::ops::reader::text(path)?;
    ensure!(
        crate::auth::sha256_hex(&raw) == expected,
        "unit changed; refresh before continuing"
    );
    Ok(raw)
}

async fn verify(name: &str, raw: &str) -> Result<()> {
    checked_host("systemctl", &["is-active", &unit(name)]).await?;
    if let Some(project) = Project::read(raw)? {
        projects::wait_until_ready(name, &project).await?;
    }
    Ok(())
}

async fn reload(name: &str, running: bool, raw: &str, restoring: bool) -> Result<()> {
    checked_host("systemctl", &["daemon-reload"]).await?;
    if running {
        if restoring {
            // A bad candidate may exhaust StartLimitBurst. Clear the failed
            // candidate's counter so that the known good unit can start.
            checked_host("systemctl", &["reset-failed", &unit(name)]).await?;
        }
        checked_host("systemctl", &["restart", &unit(name)]).await?;
        verify(name, raw).await?;
    }
    Ok(())
}

pub(crate) async fn update(state: &AppState, name: &str, revision: &str, edit: Edit) -> Result<()> {
    let service = unit(name);
    let path = directory().join(&service);
    let raw = read_version(&path, revision)?;
    let updated = match edit {
        Edit::Definition(fields) => fields.render(state, name, Some(&raw), None).await?,
        Edit::Limits(limits) => patch_service_limits(&raw, &limits)?,
    };
    if updated == raw {
        return Ok(());
    }
    let (ok, status) = run_host(
        "systemctl",
        &["show", "-p", "ActiveState", "--value", &service],
    )
    .await?;
    ensure!(
        ok && matches!(status.as_str(), "active" | "failed" | "inactive"),
        "service is changing state: {status}"
    );
    let running = status == "active";
    read_version(&path, revision)?;
    crate::ops::write_atomic(&path, updated.as_bytes())?;
    if let Err(cause) = reload(name, running, &updated, false).await {
        let rollback: Result<()> = async {
            read_version(&path, &crate::auth::sha256_hex(&updated))?;
            crate::ops::write_atomic(&path, raw.as_bytes())?;
            reload(name, running, &raw, true).await
        }
        .await;
        if let Err(err) = rollback {
            bail!("{cause}; rollback incomplete: {err}")
        }
        return Err(cause);
    }
    Ok(())
}

pub(crate) async fn create(
    state: &AppState,
    name: &str,
    definition: Definition,
    based_on: Option<&projects::Target>,
    mut release: Option<projects::git::Release>,
) -> Result<Option<String>> {
    let service = unit(name);
    let path = directory().join(&service);
    ensure!(
        !path.try_exists()? && !path.is_symlink(),
        "unit already exists"
    );
    ensure!(
        definition.uses_git() == release.is_some(),
        "missing release files"
    );
    if let Some(dir) = &mut release {
        dir.activate()?;
    }
    let raw = definition.render(state, name, None, based_on).await?;
    let project_id = Project::read(&raw)?.map(|project| project.id);
    crate::ops::write_atomic(&path, raw.as_bytes())?;
    let start: Result<()> = async {
        checked_host("systemctl", &["daemon-reload"]).await?;
        if let Some(dir) = &release {
            crate::tasks::journal::append(
                &state.db,
                dir.task,
                format!("[release start] {service}\n[progress] 75\n"),
            )?;
        }
        checked_host("systemctl", &["enable", "--now", &service]).await?;
        if let Some(dir) = &release {
            crate::tasks::journal::append(
                &state.db,
                dir.task,
                "[release health]\n[progress] 90\n",
            )?;
        }
        verify(name, &raw).await?;
        read_version(&path, &crate::auth::sha256_hex(&raw))?;
        Ok(())
    }
    .await;
    if let Err(cause) = start {
        let rollback: Result<()> = async {
            let revision = crate::auth::sha256_hex(&raw);
            read_version(&path, &revision)?;
            checked_host("systemctl", &["disable", "--now", &service]).await?;
            read_version(&path, &revision)?;
            fs::remove_file(&path)?;
            checked_host("systemctl", &["daemon-reload"]).await
        }
        .await;
        if let Err(err) = rollback {
            if let Some(dir) = &mut release
                && path.try_exists().unwrap_or(true)
            {
                dir.keep();
            }
            bail!("{cause}; rollback incomplete: {err}")
        }
        return Err(cause);
    }
    if let Some(dir) = &mut release {
        dir.keep();
    }
    Ok(project_id)
}

pub(crate) async fn control(
    state: &AppState,
    name: &str,
    revision: &str,
    action: &str,
) -> Result<()> {
    let service = unit(name);
    let path = directory().join(&service);
    let raw = read_version(&path, revision)?;
    if action == "delete" {
        if let Some(project) = Project::read(&raw)? {
            let links = projects::linked_sites(state, &project)?;
            ensure!(
                links.is_empty(),
                "switch linked websites before deleting this project: {}",
                links
                    .iter()
                    .map(|link| link.domain.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
        checked_host("systemctl", &["disable", "--now", &service]).await?;
        read_version(&path, revision)?;
        fs::remove_file(&path)?;
        checked_host("systemctl", &["daemon-reload"]).await?;
        return Ok(());
    }
    ensure!(
        matches!(action, "start" | "stop" | "restart"),
        "invalid system service action"
    );
    checked_host("systemctl", &[action, &service]).await?;
    if action == "stop" {
        let (ok, status) = run_host(
            "systemctl",
            &["show", "-p", "ActiveState", "--value", &service],
        )
        .await?;
        ensure!(
            ok && matches!(status.as_str(), "inactive" | "failed"),
            "service did not stop: {status}"
        );
    } else {
        verify(name, &raw).await?;
    }
    Ok(())
}
