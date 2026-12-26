//! Only manage projects with our own single Compose file. Never execute paths from Docker labels.
use super::{Action, rows, run, valid_name};
use crate::auth::sha256_hex;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub(crate) fn project_name(name: &str) -> bool {
    valid_name(name)
        && name.len() <= 100
        && !name.contains('.')
        && !name.bytes().any(|b| b.is_ascii_uppercase())
}

fn project_file(base: &Path, name: &str) -> Result<PathBuf> {
    ensure!(project_name(name), "invalid Compose project name");
    let dir = base.join(name);
    let file = dir.join("compose.yaml");
    ensure!(
        !base.is_symlink() && !dir.is_symlink() && !file.is_symlink(),
        "unexpected Compose symlink"
    );
    Ok(file)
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
    if base.is_dir() && !base.is_symlink() {
        for entry in fs::read_dir(base)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if project_file(base, &name).is_ok_and(|p| p.is_file())
                && !list.iter().any(|v| v["Name"] == name)
            {
                list.push(json!({"Name":name,"Managed":true,"Deployed":false,"Status":"offline","ConfigFiles":base.join(&name).join("compose.yaml")}));
            }
        }
    }
    Ok(list)
}

fn content(file: &Path) -> Result<String> {
    ensure!(
        file.metadata()?.len() <= 256 * 1024,
        "Compose file too large"
    );
    Ok(fs::read_to_string(file)?)
}

pub(super) async fn read(base: &Path, name: &str) -> Result<Value> {
    let file = project_file(base, name)?;
    let list = projects(base).await?;
    ensure!(
        list.iter()
            .any(|v| v["Name"] == name && v["Managed"] == true),
        "external or missing project"
    );
    let text = content(&file)?;
    Ok(json!({"text":text,"revision":sha256_hex(&text)}))
}

async fn members(name: &str) -> Result<Vec<Value>> {
    ensure!(project_name(name), "invalid Compose project name");
    let filter = format!("label=com.docker.compose.project={name}");
    let members = run(
        &[
            "ps",
            "-a",
            "--no-trunc",
            "--filter",
            &filter,
            "--format",
            r#"{"id":{{json .ID}},"name":{{json .Names}},"state":{{json .State}}}"#,
        ],
        10,
        2 * 1024 * 1024,
    )
    .await?;
    rows(&members)
}

/// Store apps live outside the Compose editor. Resolve their containers by project
/// label so log access does not require loading or interpreting a Compose file.
pub async fn app_logs(project: &str) -> Result<String> {
    let containers = members(project).await?;
    ensure!(!containers.is_empty(), "no containers found for {project}");
    let budget = 512 * 1024 / containers.len();
    let mut lines = Vec::new();
    for item in &containers {
        let id = item["id"].as_str().context("missing container ID")?;
        ensure!(valid_name(id), "invalid container ID");
        let name = item["name"].as_str().unwrap_or(id);
        let log = run(&["logs", "--timestamps", "--tail", "250", id], 10, budget)
            .await
            .with_context(|| format!("cannot read logs for {name}"))?;
        if containers.len() == 1 {
            return Ok(log);
        }
        for line in log.lines() {
            let (time, body) = line.split_once(' ').unwrap_or(("", line));
            lines.push(format!("{time} [{name}] {body}"));
        }
    }
    lines.sort_by(|a, b| {
        a.split_once(' ')
            .map(|v| v.0)
            .cmp(&b.split_once(' ').map(|v| v.0))
    });
    Ok(lines.join("\n"))
}

pub(super) async fn logs(base: &Path, name: &str, tail: u16) -> Result<Value> {
    ensure!(project_name(name), "invalid Compose project name");
    let n = tail.clamp(1, 2000).to_string();
    let list = projects(base).await?;
    let entry = list
        .iter()
        .find(|v| v["Name"] == name)
        .context("Compose project not found")?;
    let containers = members(name).await?;
    let text = async {
        if entry["Managed"] == true {
            let file = project_file(base, name)?;
            run(
                &[
                    "compose",
                    "--ansi",
                    "never",
                    "--project-name",
                    name,
                    "--file",
                    file.to_str().context("invalid Compose path")?,
                    "logs",
                    "--timestamps",
                    "--tail",
                    &n,
                ],
                20,
                512 * 1024,
            )
            .await
        } else {
            run(
                &[
                    "compose",
                    "--ansi",
                    "never",
                    "--project-name",
                    name,
                    "logs",
                    "--timestamps",
                    "--tail",
                    &n,
                ],
                20,
                512 * 1024,
            )
            .await
        }
    }
    .await;
    match text {
        Ok(text) => Ok(json!({"text":text,"containers":containers})),
        Err(error) if !containers.is_empty() => {
            Ok(json!({"text":"","containers":containers,"error":error.to_string()}))
        }
        Err(error) => Err(error),
    }
}

pub(super) fn validate(req: &Action) -> Result<()> {
    ensure!(
        project_name(&req.target),
        "use a lowercase Compose project name"
    );
    if req.action == "compose.save" {
        ensure!(
            !req.yaml.trim().is_empty() && req.yaml.len() <= 256 * 1024,
            "Compose YAML must be nonempty and at most 256 KiB"
        );
        let doc: yaml_serde::Value =
            yaml_serde::from_str(&req.yaml).map_err(|_| anyhow::anyhow!("invalid Compose YAML"))?;
        ensure!(
            doc["services"].as_mapping().is_some_and(|s| !s.is_empty()),
            "Compose requires services"
        );
    }
    Ok(())
}

async fn invoke(file: &Path, name: &str, action: &[&str]) -> Result<String> {
    let mut args = vec![
        "compose",
        "--ansi",
        "never",
        "--project-name",
        name,
        "--file",
        file.to_str().context("invalid Compose path")?,
    ];
    args.extend_from_slice(action);
    run(&args, 900, 32 * 1024).await
}

pub(super) async fn execute(base: &Path, req: &Action) -> Result<String> {
    let name = req.target.as_str();
    let file = project_file(base, name)?;
    let list = projects(base).await?;
    let prior = list.iter().find(|p| p["Name"] == name);
    ensure!(
        list.iter()
            .filter(|p| p["Name"] == name)
            .all(|p| p["Managed"] == true),
        "external Compose project is read-only"
    );
    if req.action == "compose.save" {
        let check_revision = || -> Result<()> {
            let rev = if file.is_file() {
                sha256_hex(content(&file)?)
            } else {
                String::new()
            };
            ensure!(
                rev == req.revision,
                "project changed or already exists; reopen before saving"
            );
            Ok(())
        };
        check_revision()?;
        let dir = file.parent().context("invalid project directory")?;
        fs::create_dir_all(dir)?;
        let temp = dir.join(format!(".{}.yaml", uuid::Uuid::new_v4()));
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut handle = options.open(&temp)?;
        let saved = async {
            handle.write_all(req.yaml.as_bytes())?;
            handle.sync_all()?;
            drop(handle);
            invoke(&temp, name, &["config", "--quiet"]).await?;
            check_revision()?;
            fs::rename(&temp, &file)?;
            Ok::<_, anyhow::Error>("Compose configuration saved".to_owned())
        }
        .await;
        if saved.is_err() {
            let _ = fs::remove_file(temp);
        }
        return saved;
    }
    let project = prior.context("project not found")?;
    let action: &[&str] = match req.action.as_str() {
        "compose.up" => &["up", "-d"],
        "compose.down" => &["down"],
        "compose.pull" => &["pull"],
        "compose.stop" => &["stop"],
        "compose.restart" => &["restart"],
        "compose.remove" => {
            ensure!(
                project["Deployed"] == false,
                "take the project down before deleting its configuration"
            );
            fs::remove_file(&file)?;
            return Ok("Compose configuration removed".into());
        }
        _ => anyhow::bail!("unknown Compose action"),
    };
    invoke(&file, name, action).await?;
    Ok(format!("{} {}", req.action, name))
}
