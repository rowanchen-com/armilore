//! A recovery ticket contains only identities and restart policy. The stopped
//! original container itself is the rollback copy, including its writable layer.
use super::super::{hex_id, valid_name};
use crate::config::Layout;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Copy, Clone, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Phase {
    Preparing,
    Switching,
    Ready,
    Restoring,
    Finishing,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Ticket {
    pub original: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_swap: Option<crate::docker::volume::Swap>,
    pub candidate: Option<String>,
    pub name: String,
    pub image: String,
    pub running: bool,
    pub start_new: bool,
    pub restart: Value,
    pub revision: String,
    pub phase: Phase,
}

fn directory(layout: &Layout) -> Result<PathBuf> {
    let dir = layout.recovery_dir.join("docker-replacements");
    ensure!(
        !layout.recovery_dir.is_symlink() && !dir.is_symlink(),
        "unexpected Docker journal symlink"
    );
    Ok(dir)
}

impl Ticket {
    pub fn stage(&self) -> String {
        format!("armilore-stage-{}", self.revision)
    }
    pub fn backup(&self) -> String {
        format!("armilore-old-{}", self.revision)
    }
    fn path(&self, layout: &Layout) -> Result<PathBuf> {
        ensure!(hex_id(&self.original), "invalid source ID");
        Ok(directory(layout)?.join(format!("{}.json", self.original)))
    }
    fn current_path(&self, layout: &Layout) -> Result<PathBuf> {
        let path = self.path(layout)?;
        let current = load(layout, &path)?;
        ensure!(
            current.revision == self.revision
                && current.name == self.name
                && current.volume_swap == self.volume_swap
                && (current.candidate.is_none() || current.candidate == self.candidate),
            "the Docker recovery ticket has changed"
        );
        Ok(path)
    }
    pub fn save(&self, layout: &Layout) -> Result<()> {
        // The first write reserves the source. Record the returned ID while
        // still preparing, before inspecting the candidate or touching the source.
        let path = if self.phase == Phase::Preparing && self.candidate.is_none() {
            let path = self.path(layout)?;
            ensure!(!path.try_exists()?, "another replacement is pending");
            path
        } else {
            self.current_path(layout)?
        };
        crate::ops::write_atomic(&path, &serde_json::to_vec(self)?)?;
        sync(layout)
    }
    pub fn clear(&self, layout: &Layout) -> Result<()> {
        fs::remove_file(self.current_path(layout)?)?;
        sync(layout)
    }
    pub fn response(&self) -> Value {
        let volumes = self.volume_swap.as_ref().map(|swap| {
            json!({
                "source":swap.source, "destination":swap.destination
            })
        });
        json!({
            "original":self.original, "candidate":self.candidate, "name":self.name,
            "image":self.image, "revision":self.revision, "phase":self.phase,
            "running":self.start_new, "volumes":volumes
        })
    }
    pub fn protects_id(&self, id: &str) -> bool {
        self.original == id || self.candidate.as_deref() == Some(id)
    }
    pub fn protects_name(&self, name: &str) -> bool {
        // A different container may now occupy a former name. Only the
        // in-flight create lacks a full ID and needs a name-based fallback.
        self.candidate.is_none() && name == self.stage()
    }
    pub fn protects_row(&self, row: &Value) -> bool {
        row["ID"].as_str().is_some_and(|id| self.protects_id(id))
            || row["Names"]
                .as_str()
                .or_else(|| row["Name"].as_str())
                .is_some_and(|name| self.protects_name(name))
    }
}

fn sync(layout: &Layout) -> Result<()> {
    crate::ops::reader::directory(directory(layout)?)?.sync_all()?;
    Ok(())
}

fn load(layout: &Layout, path: &Path) -> Result<Ticket> {
    let metadata = path.symlink_metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() < 16384,
        "invalid Docker recovery ticket"
    );
    let ticket: Ticket = serde_json::from_slice(&crate::ops::reader::bytes(path)?)
        .context("unreadable Docker recovery ticket")?;
    ensure!(
        ticket.path(layout)? == path
            && valid_name(&ticket.name)
            && super::valid_ticket(&ticket.revision)
            && match ticket.candidate.as_deref() {
                Some(id) => hex_id(id) && id != ticket.original,
                None => ticket.phase == Phase::Preparing,
            },
        "invalid replacement identity"
    );
    if let Some(swap) = &ticket.volume_swap {
        swap.validate()?;
    }
    Ok(ticket)
}

pub(super) fn read(layout: &Layout) -> Result<Vec<Ticket>> {
    let dir = directory(layout)?;
    if !dir.try_exists()? {
        return Ok(vec![]);
    }
    let mut result = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        result.push(load(layout, &path)?);
    }
    result.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(result)
}
