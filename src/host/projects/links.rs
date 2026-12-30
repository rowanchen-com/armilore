//! Stable links survive a rename of a website and never silently follow a
//! deleted service when its name or port is reused.
use super::{Health, Project, health};
use crate::{host::daemons, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::{collections::BTreeMap, fs};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    pub name: String,
    pub revision: String,
}

#[derive(Deserialize, Serialize, Clone)]
pub(crate) struct Origin {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize, Serialize, Clone)]
pub(crate) struct Binding {
    pub name: String,
    pub id: String,
    pub port: u16,
}

#[derive(Serialize)]
pub(crate) struct Link {
    pub id: i64,
    pub domain: String,
    pub enabled: bool,
    pub revision: i64,
    pub previous_id: Option<String>,
}

fn load(target: &Target) -> Result<(String, String, Project)> {
    let name = daemons::valid_daemon_name(&target.name)?;
    let raw = daemons::definition_text(&name)?;
    ensure!(
        crate::auth::sha256_hex(&raw) == target.revision,
        "project changed; refresh the project list"
    );
    let project = Project::read(&raw)?.context("select a managed HTTP project")?;
    Ok((name, raw, project))
}

/// A candidate is a distinct process and code tree. Derive its origin from the
/// revision the operator saw, never from an ID submitted by the browser.
pub(crate) fn origin(target: &Target, directory: &str, command: &str) -> Result<Origin> {
    let (name, raw, project) = load(target)?;
    let source = raw
        .lines()
        .find_map(|line| line.trim().strip_prefix("WorkingDirectory="))
        .context("missing project directory")?
        .trim();
    let old = fs::canonicalize(source)?;
    let new = fs::canonicalize(directory)?;
    ensure!(
        !new.starts_with(&old) && !old.starts_with(&new),
        "use a separate directory for the new release"
    );
    // WorkingDirectory is applied before ExecStart. Relative script arguments,
    // option values and quoted paths can still select files in the old tree.
    let mut rest = command.trim();
    while !rest.is_empty() {
        let (word, tail) = command_word(rest)?;
        rest = tail.trim_start();
        let value = match word.split_once('=') {
            Some((flag, value)) if flag.starts_with('-') => value,
            _ => word,
        };
        if value.is_empty() || value.starts_with('-') || value.contains("://") {
            continue;
        }
        let path = new.join(value);
        ensure!(
            !path.starts_with(source)
                && !path.starts_with(&old)
                && !fs::canonicalize(&path).is_ok_and(|p| p.starts_with(&old)),
            "the launch command still refers to the previous project directory"
        );
    }
    Ok(Origin {
        id: project.id,
        name,
    })
}

/// Inspect a unit argument without invoking a shell or rewriting ExecStart.
fn command_word(line: &str) -> Result<(&str, &str)> {
    if let Some(rest) = line.strip_prefix(['\'', '"']) {
        let delimiter = line.as_bytes()[0];
        let mut escaped = false;
        for (index, byte) in rest.bytes().enumerate() {
            if !escaped && byte == delimiter {
                let tail = &rest[index + 1..];
                ensure!(
                    tail.is_empty() || tail.starts_with(char::is_whitespace),
                    "quote the entire launch argument"
                );
                return Ok((&rest[..index], tail));
            }
            escaped = !escaped && byte == b'\\';
        }
        anyhow::bail!("unterminated quote in launch command")
    }
    Ok(line.split_once(char::is_whitespace).unwrap_or((line, "")))
}

pub(crate) fn check_executable(command: &str, pending_directory: Option<&str>) -> Result<()> {
    let (first, _) = command_word(command)?;
    let path = Path::new(first);
    ensure!(path.is_absolute(), "use an absolute executable path");
    if pending_directory.is_some_and(|root| path.starts_with(root)) {
        // The file comes from the selected commit. Recheck after export.
        return Ok(());
    }
    let meta = fs::metadata(path).context("project executable not found")?;
    ensure!(meta.is_file(), "project executable is not a file");
    {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            meta.permissions().mode() & 0o111 != 0,
            "project file is not executable"
        );
    }
    Ok(())
}

pub(crate) fn resolve(target: &Target) -> Result<(Binding, Project)> {
    let (name, _, project) = load(target)?;
    let binding = Binding {
        name,
        id: project.id.clone(),
        port: project.settings.port,
    };
    Ok((binding, project))
}

impl Binding {
    pub async fn check(
        &self,
        upstream: &str,
        hosts: Vec<String>,
        tls: bool,
    ) -> Result<Vec<Health>> {
        let name = daemons::valid_daemon_name(&self.name)?;
        let project = Project::read(&daemons::definition_text(&name)?)?
            .context("missing project definition")?;
        ensure!(
            project.id == self.id
                && project.settings.port == self.port
                && project.upstream() == upstream,
            "project identity or endpoint changed"
        );
        health::check_hosts(&name, &project, hosts, tls).await
    }
}

pub(crate) fn inventory_links(state: &AppState) -> Result<BTreeMap<String, Vec<Link>>> {
    state.db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT json_extract(w.spec_json,'$.project.id'), w.id, w.primary_domain, w.enabled, w.revision,
                    CASE WHEN w.enabled=1 AND a.applied_at>0 AND w.custom_config=''
                         AND COALESCE(json_extract(w.spec_json,'$.maintenance.enabled'),0)=0
                         THEN json_extract(w.spec_json,'$.previous_proxy.project.id') END
             FROM websites w LEFT JOIN website_applications a ON a.website_id=w.id
             WHERE w.site_type='proxy' AND json_type(w.spec_json,'$.project.id')='text'
             ORDER BY w.primary_domain",
        )?;
        let mut rows = stmt.query([])?;
        let mut links = BTreeMap::<String, Vec<Link>>::new();
        while let Some(row) = rows.next()? {
            links.entry(row.get(0)?).or_default().push(Link {
                id: row.get(1)?,
                domain: row.get(2)?,
                enabled: row.get(3)?,
                revision: row.get(4)?,
                previous_id: row.get(5)?,
            });
        }
        Ok(links)
    })
}

pub(crate) fn linked_sites(state: &AppState, project: &Project) -> Result<Vec<Link>> {
    Ok(inventory_links(state)?
        .remove(&project.id)
        .unwrap_or_default())
}
