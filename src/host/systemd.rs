//! System-wide service inventory, including loaded instances of templates and
//! transient services which have no entry in list-unit-files.
use super::{daemons, projects::Project, run_host};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::collections::BTreeMap;
use std::time::Duration;
use tokio::process::Command;

pub(crate) fn valid_unit(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-@".contains(&b))
}

pub(crate) async fn unit_state(unit: &str) -> Result<Option<String>> {
    ensure!(valid_unit(unit), "invalid service unit");
    let mut cmd = Command::new("systemctl");
    cmd.args([
        "show",
        "--no-pager",
        "-p",
        "LoadState",
        "-p",
        "ActiveState",
        "--",
        unit,
    ]);
    let result = crate::ops::bounded_output(&mut cmd, 3)
        .await
        .with_context(|| format!("cannot inspect {unit}"))?;
    if result.lines().any(|s| s == "LoadState=not-found") {
        return Ok(None);
    }
    let state = result
        .lines()
        .find_map(|s| s.strip_prefix("ActiveState="))
        .filter(|s| !s.is_empty())
        .context("missing service state")?;
    Ok(Some(state.to_owned()))
}

async fn verify_service_unit(unit: &str) -> Result<String> {
    ensure!(valid_unit(unit), "invalid system service unit");
    let out = tokio::time::timeout(
        Duration::from_secs(4),
        Command::new("systemctl")
            .args(["show", "--property=Id,LoadState", "--", unit])
            .env_clear()
            .env(
                "PATH",
                "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            )
            .env("HOME", "/root")
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    let text = String::from_utf8_lossy(&out.stdout);
    ensure!(
        out.status.success() && text.lines().any(|s| s == "LoadState=loaded"),
        "systemd service is missing or not loaded"
    );
    let name = text
        .lines()
        .find_map(|s| s.strip_prefix("Id="))
        .unwrap_or("");
    ensure!(
        valid_unit(name) && name.ends_with(".service"),
        "cannot verify systemd service identity"
    );
    Ok(name.to_owned())
}

#[derive(Serialize)]
struct Managed {
    name: String,
    project: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Service {
    unit: String,
    load: String,
    active: String,
    sub: String,
    enabled: String,
    description: String,
    actions: Vec<&'static str>,
    managed: Option<Managed>,
}

impl Service {
    fn new(unit: &str) -> Self {
        Self {
            unit: unit.to_owned(),
            load: String::new(),
            active: "inactive".into(),
            sub: String::new(),
            enabled: String::new(),
            description: String::new(),
            actions: Vec::new(),
            managed: None,
        }
    }

    fn collect_actions(&mut self) {
        if !valid_unit(&self.unit)
            || self.unit.ends_with("@.service")
            || matches!(self.unit.as_str(), "armilore.service" | crate::update::UNIT)
            || matches!(self.enabled.as_str(), "alias" | "masked" | "masked-runtime")
            || !matches!(self.load.as_str(), "" | "loaded")
        {
            return;
        }
        // Changes to running managed services need their revision, website
        // impact and readiness checks. Boot policy is independent.
        if let Some(name) = daemons::name_from_unit(&self.unit)
            && let Ok(raw) = daemons::definition_text(name)
        {
            let project = Project::read(&raw).ok().flatten().map(|project| project.id);
            self.managed = Some(Managed {
                name: name.to_owned(),
                project,
            });
        } else {
            match self.active.as_str() {
                "active" => self.actions.extend(["stop", "restart", "reload"]),
                "inactive" | "failed" => self.actions.push("start"),
                _ => {}
            }
        }
        match self.enabled.as_str() {
            "enabled" => self.actions.push("disable"),
            "disabled" | "enabled-runtime" => self.actions.push("enable"),
            _ => {}
        }
    }
}

async fn list(args: &[&str]) -> Result<String> {
    let (ok, value) = run_host("systemctl", args).await?;
    ensure!(ok, "systemctl: {value}");
    Ok(value)
}

pub(crate) async fn inventory() -> Result<Vec<Service>> {
    let (files, loaded) = tokio::try_join!(
        list(&[
            "list-unit-files",
            "--type=service",
            "--no-legend",
            "--no-pager",
            "--full"
        ]),
        list(&[
            "list-units",
            "--type=service",
            "--all",
            "--no-legend",
            "--no-pager",
            "--plain",
            "--full"
        ]),
    )?;
    let mut services = BTreeMap::new();
    for line in files.lines() {
        let mut fields = line.split_whitespace();
        let (Some(unit), Some(enabled)) = (fields.next(), fields.next()) else {
            continue;
        };
        if !unit.ends_with(".service") {
            continue;
        }
        let mut service = Service::new(unit);
        service.enabled = enabled.to_owned();
        services.insert(unit.to_owned(), service);
    }
    for line in loaded.lines() {
        let mut fields = line.split_whitespace();
        let (Some(unit), Some(load), Some(active), Some(sub)) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if !unit.ends_with(".service") {
            continue;
        }
        let service = services
            .entry(unit.to_owned())
            .or_insert_with(|| Service::new(unit));
        service.load = load.to_owned();
        service.active = active.to_owned();
        service.sub = sub.to_owned();
        service.description = fields.collect::<Vec<_>>().join(" ");
    }
    let mut result = services.into_values().collect::<Vec<_>>();
    for service in &mut result {
        service.collect_actions();
    }
    result.sort_by_key(|service| match service.active.as_str() {
        "failed" => 0,
        "active" => 1,
        "inactive" => 3,
        _ => 2,
    });
    Ok(result)
}

pub(crate) async fn control(unit: &str, action: &str) -> Result<()> {
    ensure!(
        unit.ends_with(".service") && valid_unit(unit),
        "invalid system service"
    );
    ensure!(
        verify_service_unit(unit).await? == unit,
        "select the canonical service"
    );
    // Re-evaluate the same permissions as the list just before executing.
    let details = list(&[
        "show",
        "--property=ActiveState,UnitFileState,CanReload",
        "--",
        unit,
    ])
    .await?;
    let mut current = Service::new(unit);
    let mut can_reload = false;
    for line in details.lines() {
        match line.split_once('=') {
            Some(("ActiveState", value)) => current.active = value.into(),
            Some(("UnitFileState", value)) => current.enabled = value.into(),
            Some(("CanReload", "yes")) => can_reload = true,
            _ => {}
        }
    }
    current.collect_actions();
    ensure!(
        current.actions.contains(&action),
        "service action unavailable; refresh the list"
    );
    ensure!(
        action != "reload" || can_reload,
        "this unit does not support reload"
    );
    super::checked_host("systemctl", &[action, "--", unit]).await
}
