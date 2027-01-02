//! Only manage projects with our own single Compose file. Never execute paths from Docker labels.
use super::{Action, rows, run, valid_name};
pub(crate) mod backup;
mod document;
mod history;
pub(super) mod members;
pub(super) mod rollout;
use crate::config::Layout;
use anyhow::{Context, Result, ensure};
use document::ProjectDocument;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) fn project_name(name: &str) -> bool {
    valid_name(name)
        && name.len() <= 100
        && !name.contains('.')
        && !name.bytes().any(|b| b.is_ascii_uppercase())
}

pub(crate) fn import_project(state: &crate::state::AppState, path: &str) -> Result<Value> {
    let dir = crate::files::resolve_mutation(state, path, false)?;
    ensure!(
        dir == Path::new(path) && !dir.starts_with(state.layout.docker_dir.join("apps")),
        "choose an unmanaged project directory without symlinks"
    );
    let handle = crate::sites::defaults::open_root(Path::new("/"), &dir)?;
    let base = crate::sites::defaults::pinned(&handle);
    for candidate in [
        "compose.yaml",
        "compose.yml",
        "docker-compose.yaml",
        "docker-compose.yml",
    ] {
        let file = base.join(candidate);
        if !file.try_exists()? {
            continue;
        }
        let doc = ProjectDocument::load(&file)?;
        crate::catalog::actions::validate_compose_yaml(doc.text()?)
            .map_err(|_| anyhow::anyhow!("invalid Compose document"))?;
        return doc.response();
    }
    anyhow::bail!("no Compose document in this directory")
}

fn project_file(base: &Path, name: &str) -> Result<PathBuf> {
    ensure!(project_name(name), "invalid Compose project name");
    let dir = base.join(name);
    let file = dir.join("compose.yaml");
    ensure!(
        !base.parent().is_some_and(Path::is_symlink)
            && !base.is_symlink()
            && !dir.is_symlink()
            && !file.is_symlink(),
        "unexpected Compose symlink"
    );
    Ok(file)
}

// Find managed projects, including undeployed drafts, without following symlinks.
fn local_projects(base: &Path) -> Result<Vec<String>> {
    let mut names = Vec::new();
    if !base.is_symlink() && !base.parent().is_some_and(Path::is_symlink) && base.is_dir() {
        for entry in fs::read_dir(base)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if project_file(base, &name).is_ok_and(|p| p.is_file()) {
                names.push(name);
            }
        }
    }
    Ok(names)
}

pub(super) async fn projects(base: &Path) -> Result<Vec<Value>> {
    let mut list = rows(
        &run(
            &["compose", "ls", "--all", "--format", "json"],
            20,
            4 * 1024 * 1024,
        )
        .await?,
    )?;
    for item in &mut list {
        let owned = item["Name"]
            .as_str()
            .and_then(|name| project_file(base, name).ok())
            .is_some_and(|p| p.is_file() && item["ConfigFiles"].as_str() == p.to_str());
        item["Managed"] = json!(owned);
        item["Deployed"] = json!(true);
    }
    for name in local_projects(base)? {
        if !list.iter().any(|v| v["Name"] == name) {
            list.push(json!({"Name":name,"Managed":true,"Deployed":false,"Status":"offline","ConfigFiles":base.join(&name).join("compose.yaml")}));
        }
    }
    Ok(list)
}

pub(super) async fn archives(layout: &Layout) -> Result<Value> {
    let base = layout.docker_dir.join("compose");
    let current = projects(&base).await?;
    let mut names = history::names(layout)?;
    names.retain(|name| {
        !current
            .iter()
            .any(|item| item["Name"].as_str() == Some(name.as_str()))
    });
    Ok(json!({"names":names}))
}

pub(super) async fn read(layout: &Layout, name: &str, snapshot: &str) -> Result<Value> {
    let base = layout.docker_dir.join("compose");
    let file = project_file(&base, name)?;
    let list = projects(&base).await?;
    let active = list.iter().find(|item| item["Name"] == name);
    ensure!(
        active.is_none_or(|item| item["Managed"] == true),
        "external project is read-only"
    );
    if !snapshot.is_empty() {
        return history::get(layout, name, snapshot)?.response();
    }
    let history = history::versions(layout, name)?;
    let current = ProjectDocument::load(&file)?;
    let mut result = if active.is_some() {
        current.response()?
    } else {
        ensure!(
            !history.is_empty() && current.empty(),
            "project is missing or files have changed"
        );
        json!({"text":"","revision":"","dotenv":"","env_revision":"","archived":true})
    };
    result["history"] = json!(history);
    Ok(result)
}

pub(super) fn validate(req: &Action) -> Result<()> {
    ensure!(
        project_name(&req.target),
        "use a lowercase Compose project name"
    );
    if req.is_rollout() {
        return rollout::validate(req);
    }
    if req.action.starts_with("compose.service.") {
        members::validate(req)?;
    } else {
        ensure!(
            req.targets.is_empty(),
            "unexpected Compose replica selection"
        );
    }
    if matches!(req.action.as_str(), "compose.save" | "compose.apply") {
        ensure!(req.env_revision.is_some(), "missing environment revision");
        ensure!(
            !(req.remove_dotenv && req.dotenv.is_some()),
            "conflicting environment edits"
        );
        if req.action == "compose.apply" {
            ensure!(req.confirm == req.target, "confirm Compose deployment");
        }
        ensure!(
            !req.yaml.contains('\0') && !req.yaml.trim().is_empty() && req.yaml.len() <= 256 * 1024,
            "Compose YAML must be nonempty and at most 256 KiB"
        );
        ensure!(
            req.dotenv
                .as_ref()
                .is_none_or(|text| text.len() <= 256 * 1024 && !text.contains('\0')),
            "invalid project environment"
        );

        let doc: yaml_serde::Value =
            yaml_serde::from_str(&req.yaml).map_err(|_| anyhow::anyhow!("invalid Compose YAML"))?;
        ensure!(
            doc["services"].as_mapping().is_some_and(|s| !s.is_empty()),
            "Compose requires services"
        );
    }
    if req.action == "compose.remove" {
        ensure!(
            !req.revision.is_empty() && req.env_revision.is_some(),
            "reopen the project before archiving"
        );
    }
    ensure!(
        !req.pull_always || req.action == "compose.apply",
        "pull policy requires deployment"
    );
    Ok(())
}

async fn invoke(file: &Path, env: &Path, name: &str, action: &[&str]) -> Result<String> {
    invoke_document(file, env, name, action, None).await
}

async fn invoke_document(
    file: &Path,
    env: &Path,
    name: &str,
    action: &[&str],
    draft: Option<&str>,
) -> Result<String> {
    invoke_progress(file, env, name, action, draft, None).await
}

async fn invoke_progress(
    file: &Path,
    env: &Path,
    name: &str,
    action: &[&str],
    draft: Option<&str>,
    progress: Option<&super::transfer::Transfer<'_>>,
) -> Result<String> {
    let dir = file.parent().context("invalid Compose path")?;
    ensure!(!env.is_symlink(), "unexpected Compose environment symlink");
    let mut args = vec![
        "compose",
        "--ansi",
        "never",
        "--project-name",
        name,
        "--project-directory",
        dir.to_str().context("invalid Compose path")?,
        "--file",
        if draft.is_some() {
            "-"
        } else {
            file.to_str().context("invalid Compose path")?
        },
    ];
    if env.is_file() {
        args.extend([
            "--env-file",
            env.to_str().context("invalid environment path")?,
        ]);
    }
    args.extend_from_slice(action);
    let (seconds, limit) = match action.first().copied() {
        Some("config") => (20, 2 * 1024 * 1024),
        Some("up") if action.contains(&"--no-deps") => (240, 32 * 1024),
        _ => (900, 32 * 1024),
    };
    match super::execute_cli(
        tokio::process::Command::new("docker"),
        &args,
        seconds,
        limit,
        draft.unwrap_or_default(),
        progress,
    )
    .await
    .map(|output| output.out.trim().to_owned())
    {
        Err(error) if error.to_string().starts_with("Docker ") => {
            // Compose diagnostics can include secrets from .env or interpolated YAML.
            let message = error.to_string();
            let detail = if message.contains("port is already allocated")
                || message.contains("address already in use")
            {
                "a published port is already in use"
            } else if message.contains("pull access denied") || message.contains("unauthorized") {
                "image registry authorization failed"
            } else if message.contains("unhealthy") {
                "a service failed its health check"
            } else if message.contains("unknown flag") {
                "installed Compose does not support a required option"
            } else if action.first() == Some(&"config") {
                "check service definitions, environment files and variable references"
            } else {
                "check service logs and daemon state"
            };
            anyhow::bail!(
                "Compose {} failed: {detail}",
                action.first().copied().unwrap_or("operation")
            );
        }
        result => result,
    }
}

async fn deploy(file: &Path, req: &Action, publish: &(dyn Fn(String) + Sync)) -> Result<()> {
    let mut args = vec!["up", "-d", "--wait", "--wait-timeout", "120"];
    if req.pull_always {
        args.extend(["--pull", "always"]);
    }
    let progress = super::transfer::Transfer::compose(publish);
    invoke_progress(
        file,
        &file.with_file_name(".env"),
        &req.target,
        &args,
        None,
        Some(&progress),
    )
    .await?;
    Ok(())
}

pub(super) async fn execute(
    layout: &Layout,
    req: &Action,
    publish: &(dyn Fn(String) + Sync),
) -> Result<String> {
    let base = layout.docker_dir.join("compose");
    let name = req.target.as_str();
    if req.action == "compose.dismiss" {
        return rollout::dismiss(layout, req);
    }
    let file = project_file(&base, name)?;
    let list = projects(&base).await?;
    let prior = list.iter().find(|p| p["Name"] == name);
    ensure!(
        list.iter()
            .filter(|p| p["Name"] == name)
            .all(|p| p["Managed"] == true),
        "external Compose project is read-only"
    );
    let deployed = prior.is_some_and(|p| p["Deployed"] == true);
    if req.is_rollout() {
        return rollout::execute(layout, &file, req, publish).await;
    }
    ensure!(
        rollout::recovery(layout, name)?.is_null(),
        "resolve the interrupted service update first"
    );
    if req.action.starts_with("compose.service.") {
        ensure!(deployed, "project is not deployed");
        return members::operate(req, &file, publish).await;
    }
    members::verify_project(name, &file, deployed).await?;
    if matches!(req.action.as_str(), "compose.save" | "compose.apply") {
        return document::save(layout, &file, req, publish).await;
    }
    let project = prior.context("project not found")?;
    let action: &[&str] = match req.action.as_str() {
        "compose.up" => {
            publish("compose.deploying".into());
            deploy(&file, req, publish).await?;
            return Ok(format!("compose.up {name}"));
        }
        "compose.start" => &["start"],
        "compose.down" => &["down"],
        "compose.pull" => &["pull"],
        "compose.stop" => &["stop"],
        "compose.restart" => &["restart"],
        "compose.remove" => {
            ensure!(
                project["Deployed"] == false,
                "take the project down before deleting its configuration"
            );
            return document::archive(layout, &file, req);
        }
        _ => anyhow::bail!("unknown Compose action"),
    };
    invoke(&file, &file.with_file_name(".env"), name, action).await?;
    Ok(format!("{} {}", req.action, name))
}
