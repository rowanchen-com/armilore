//! Shared systemd definition validation and section-aware editing.
use crate::host::projects::{self, Project, Settings};
use crate::state::AppState;
use anyhow::{Result, ensure};
use serde::Deserialize;

pub(super) const RUNTIME_COMMENT: &str = "# Armilore-Runtime=";

#[derive(Deserialize)]
pub(crate) struct Limits {
    memory_limit_mb: Option<u64>,
    restart_max: Option<u32>,
}

#[derive(Deserialize)]
pub(crate) struct Definition {
    #[serde(default)]
    description: String,
    exec_start: String,
    working_dir: String,
    runtime: Option<String>,
    #[serde(default = "default_root_user")]
    user: String,
    project: Option<Settings>,
    git: Option<projects::git::Revision>,
    #[serde(flatten)]
    limits: Limits,
}

impl Definition {
    pub fn uses_git(&self) -> bool {
        self.git.is_some()
    }

    pub(super) async fn release_source(
        &self,
        state: &AppState,
        name: &str,
    ) -> Result<&projects::git::Revision> {
        let Some(source) = &self.git else {
            anyhow::bail!("missing Git release")
        };
        let Some(settings) = &self.project else {
            anyhow::bail!("Git releases require a managed HTTP project")
        };
        self.verify_source(state, name, source)?;
        self.validate()?;
        projects::check_executable(self.exec_start.trim(), Some(self.working_dir.trim()))?;
        settings
            .check_resources(state, name, self.user.trim(), None)
            .await?;
        Ok(source)
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            matches!(
                self.runtime.as_deref(),
                None | Some("" | "node" | "python" | "go" | "java" | "dotnet")
            ),
            "unknown service runtime"
        );
        validate_daemon_fields(
            self.description.trim(),
            self.exec_start.trim(),
            self.working_dir.trim(),
            self.user.trim(),
            self.project.is_some(),
        )?;
        self.limits.validate()
    }

    fn verify_source(
        &self,
        state: &AppState,
        name: &str,
        source: &projects::git::Revision,
    ) -> Result<()> {
        ensure!(
            source.destination(state, name)?.to_str() == Some(self.working_dir.trim()),
            "project path changed; review the Git release again"
        );
        Ok(())
    }

    pub async fn render(
        mut self,
        state: &AppState,
        name: &str,
        raw: Option<&str>,
        based_on: Option<&projects::Target>,
    ) -> Result<String> {
        self.validate()?;
        let old = raw.map(Project::read).transpose()?.flatten();
        ensure!(
            raw.is_none() || self.git.is_none(),
            "prepare a separate Git release"
        );
        if let Some(source) = old.as_ref().and_then(|project| project.git.as_ref()) {
            self.verify_source(state, name, source)?;
        }
        ensure!(
            raw.is_none() || old.is_some() == self.project.is_some(),
            "the service type cannot be changed in place"
        );
        ensure!(
            based_on.is_none() || raw.is_none() && self.project.is_some(),
            "only new HTTP projects can be prepared as a release"
        );
        let project = if let Some(settings) = self.project.take() {
            let mut project = Project::configure(
                state,
                name,
                settings,
                old.as_ref(),
                self.user.trim(),
                self.exec_start.trim(),
                self.working_dir.trim(),
            )
            .await?;
            if let Some(base) = based_on {
                project.origin = Some(projects::origin(
                    base,
                    self.working_dir.trim(),
                    self.exec_start.trim(),
                )?);
            }
            if self.git.is_some() {
                project.git = self.git.take();
            }
            self.user = project.account(self.user.trim());
            Some(project)
        } else {
            None
        };
        let mut text = if let Some(existing) = raw {
            patch_daemon_fields(existing, &self)?
        } else {
            if self.description.trim().is_empty() {
                self.description = format!("Armilore Managed Service: {name}");
            }
            render_daemon_unit(
                self.description.trim(),
                self.user.trim(),
                self.working_dir.trim(),
                self.exec_start.trim(),
                self.limits.memory_limit_mb,
                self.limits.restart_max,
            )
        };
        // Keep the label with the unit across edits, backups and rollbacks.
        // Older clients omit it, while an explicit empty value clears it.
        if let Some(runtime) = &self.runtime {
            let mut labeled = String::with_capacity(text.len() + 32);
            if !runtime.is_empty() {
                labeled.push_str(&format!("{RUNTIME_COMMENT}{runtime}\n"));
            }
            for line in text.lines() {
                if !line.starts_with(RUNTIME_COMMENT) {
                    labeled.push_str(line);
                    labeled.push('\n');
                }
            }
            text = labeled;
        }
        match project {
            Some(project) => project.install_in_unit(&text),
            None => Ok(text),
        }
    }
}

impl Limits {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.memory_limit_mb
                .is_none_or(|mb| (1..=1_048_576).contains(&mb))
                && self.restart_max.is_none_or(|n| (1..=100).contains(&n)),
            "invalid service limits"
        );
        Ok(())
    }
}
fn default_root_user() -> String {
    "root".into()
}

fn validate_daemon_fields(
    description: &str,
    exec: &str,
    workdir: &str,
    run_user: &str,
    allow_dynamic_user: bool,
) -> Result<()> {
    ensure!(
        !exec.is_empty()
            && exec.len() <= 512
            && !exec.chars().any(char::is_control)
            && workdir.starts_with('/')
            && workdir.len() <= 256
            && !workdir.chars().any(char::is_control)
            && description.chars().count() <= 120
            && !description.chars().any(char::is_control)
            && ![exec, workdir, run_user, description]
                .iter()
                .any(|v| v.ends_with('\\'))
            && (allow_dynamic_user || !run_user.is_empty())
            && run_user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
        "valid ExecStart, WorkingDirectory, and User required"
    );
    Ok(())
}

fn patch_daemon_fields(raw: &str, req: &Definition) -> Result<String> {
    let mut result = String::new();
    let mut section = "";
    let (mut units, mut services) = (0, 0);
    for line in raw.lines() {
        let s = line.trim();
        ensure!(
            !s.ends_with('\\'),
            "cannot safely edit a unit with line continuations"
        );
        if s.starts_with('[') {
            section = s;
            result.push_str(line);
            result.push('\n');
            match s {
                "[Unit]" => {
                    units += 1;
                    result.push_str("Description=");
                    result.push_str(req.description.trim());
                    result.push('\n');
                }
                "[Service]" => {
                    services += 1;
                    result.push_str("User=");
                    result.push_str(req.user.trim());
                    result.push('\n');
                    result.push_str("WorkingDirectory=");
                    result.push_str(req.working_dir.trim());
                    result.push('\n');
                    result.push_str("ExecStart=");
                    result.push_str(req.exec_start.trim());
                    result.push('\n');
                }
                _ => {}
            }
            continue;
        }
        let key = s.split_once('=').map(|(key, _)| key.trim());
        if (section == "[Unit]" && matches!(key, Some("Description")))
            || (section == "[Service]"
                && matches!(key, Some("User" | "WorkingDirectory" | "ExecStart")))
        {
            continue;
        }
        result.push_str(line);
        result.push('\n');
    }
    ensure!(units == 1 && services == 1, "unexpected unit layout");
    patch_service_limits(&result, &req.limits)
}

fn render_daemon_unit(
    desc: &str,
    run_user: &str,
    workdir: &str,
    exec: &str,
    memory_limit_mb: Option<u64>,
    restart_max: Option<u32>,
) -> String {
    let (unit_extra, svc_extra) = daemon_limit_lines(memory_limit_mb, restart_max);
    format!(
        "[Unit]\nDescription={desc}\nAfter=network-online.target\nWants=network-online.target\n{unit_extra}\n[Service]\nType=simple\nUser={run_user}\nWorkingDirectory={workdir}\nExecStart={exec}\nRestart=on-failure\nRestartSec=5\n{svc_extra}\n[Install]\nWantedBy=multi-user.target\n"
    )
}

fn daemon_limit_lines(memory_limit_mb: Option<u64>, restart_max: Option<u32>) -> (String, String) {
    let mut unit_extra = String::new();
    if let Some(max_restarts) = restart_max.filter(|&v| v > 0) {
        let clamped = max_restarts.min(100);
        // systemd requires StartLimit* directives in [Unit] (not [Service]).
        let window_secs = u64::from(clamped) * 15;
        unit_extra.push_str(&format!(
            "StartLimitIntervalSec={window_secs}\nStartLimitBurst={clamped}\n"
        ));
    }
    let mut svc_extra = String::new();
    if let Some(mb) = memory_limit_mb.filter(|&v| v > 0) {
        let clamped = mb.min(1_048_576);
        // Use cgroup v2 standard MemoryMax instead of deprecated MemoryLimit.
        svc_extra.push_str(&format!("MemoryMax={clamped}M\n"));
    }

    (unit_extra, svc_extra)
}

pub(crate) fn patch_service_limits(raw: &str, req: &Limits) -> Result<String> {
    req.validate()?;
    let (unit, service) = daemon_limit_lines(req.memory_limit_mb, req.restart_max);
    let mut result = String::new();
    let mut section = "";
    let (mut units, mut services) = (0, 0);
    for line in raw.lines() {
        let s = line.trim();
        ensure!(
            !s.ends_with('\\'),
            "cannot safely edit a unit with line continuations"
        );
        if s.starts_with('[') {
            section = s;
            result.push_str(line);
            result.push('\n');
            match s {
                "[Unit]" => {
                    units += 1;
                    result.push_str(&unit);
                }
                "[Service]" => {
                    services += 1;
                    result.push_str(&service);
                }
                _ => {}
            }
            continue;
        }
        if let Some((key, _)) = s.split_once('=') {
            let key = key.trim();
            if (matches!(section, "[Service]" | "[Unit]")
                && matches!(
                    key,
                    "StartLimitIntervalSec" | "StartLimitBurst" | "StartLimitInterval"
                ))
                || (section == "[Service]" && matches!(key, "MemoryMax" | "MemoryLimit"))
            {
                continue;
            }
        }
        result.push_str(line);
        result.push('\n');
    }
    ensure!(units == 1 && services == 1, "unexpected unit layout");
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daemon_limits_use_the_correct_unit_sections() {
        let unit = render_daemon_unit(
            "Demo",
            "www-data",
            "/srv/app",
            "/srv/app/bin",
            Some(512),
            Some(5),
        );
        let unit_pos = unit.find("[Unit]").unwrap();
        let svc_pos = unit.find("[Service]").unwrap();
        let burst_pos = unit.find("StartLimitBurst=5").unwrap();
        let mem_pos = unit.find("MemoryMax=512M").unwrap();
        assert!(burst_pos > unit_pos && burst_pos < svc_pos);
        assert!(mem_pos > svc_pos);
    }
}
