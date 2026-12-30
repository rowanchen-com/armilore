//! A Git release outlives the HTTP request. Cancellation is available until
//! publication of the new unit begins. Switching website traffic is separate.
use super::{definition::Definition, directory, lifecycle, unit, valid_daemon_name};
use crate::host::projects;
use crate::state::AppState;
use crate::tasks::{Cancelled, Control, journal};
use anyhow::{Context, Result, ensure};
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct Report<'a> {
    unit: String,
    project_id: Option<&'a str>,
}

/// Navigation belongs to the release task, even if the failed service
/// has already been removed. Never resolve a new project by reused name.
pub(crate) fn report<'a>(name: &str, status: &str, output: &'a str) -> Option<Report<'a>> {
    let unit = unit(&valid_daemon_name(name).ok()?);
    if !output
        .lines()
        .any(|line| line.strip_prefix("[release start] ") == Some(unit.as_str()))
    {
        return None;
    }
    let project_id = output
        .lines()
        .find_map(|line| line.strip_prefix("[release ready] "))
        .filter(|id| {
            status == "success" && id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
        });
    Some(Report { unit, project_id })
}

pub(crate) async fn submit(
    state: AppState,
    name: &str,
    definition: Definition,
    based_on: Option<projects::Target>,
    actor: String,
    ip: String,
) -> Result<i64> {
    let name = valid_daemon_name(name)?;
    let path = directory().join(unit(&name));
    ensure!(
        !path.try_exists()? && !path.is_symlink(),
        "unit already exists"
    );
    if let Some(base) = &based_on {
        projects::resolve(base)?;
    }
    let source = definition.release_source(&state, &name).await?.clone();
    let task = journal::reserve(
        &state.db,
        "project.release",
        &name,
        &format!("[release fetch] {}\n[progress] 5\n", source.commit),
        "a release for this project is already in progress",
    )?;
    tokio::spawn(async move {
        let result = run(&state, &name, definition, based_on.as_ref(), &source, task).await;
        let (status, message) = match result {
            Ok(id) => ("success", format!("[release ready] {id}\n[progress] 100\n")),
            Err(error) if error.is::<Cancelled>() => {
                ("cancelled", "[release cancelled]\n".to_owned())
            }
            Err(error) => ("failed", format!("[release failed] {error:#}\n")),
        };
        journal::finish(&state.db, task, status, &message);
        state.db.log_operation(
            "system",
            "project.release",
            &format!("{name} / #{task}"),
            &actor,
            &ip,
            status,
        );
    });
    Ok(task)
}

async fn run(
    state: &AppState,
    name: &str,
    definition: Definition,
    based_on: Option<&projects::Target>,
    source: &projects::git::Revision,
    task: i64,
) -> Result<String> {
    let mut control = Control::register(task)?;
    let release = source.prepare(state, name, task, &mut control).await?;
    // Holding this lock while fetching would block unrelated host changes.
    let _guard = tokio::select! {
        _ = control.requested() => return Err(Cancelled.into()),
        guard = crate::ops::lock_resource("system") => guard,
    };
    if control.close().is_some() {
        return Err(Cancelled.into());
    }
    lifecycle::create(state, name, definition, based_on, Some(release))
        .await?
        .context("missing Git project ID")
}
