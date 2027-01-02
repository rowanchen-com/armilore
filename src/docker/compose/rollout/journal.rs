//! A node-local checkpoint is persisted before changing the service's tag or YAML.
//! The project environment stays in the private journal, never in the API report.
use super::{Layout, ProjectDocument, Ticket};
use crate::docker::{
    hex_id, image,
    images::{check, digest},
    valid_name,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

fn directory(layout: &Layout) -> Result<PathBuf> {
    let dir = layout.recovery_dir.join("compose-rollouts");
    ensure!(
        !layout.recovery_dir.is_symlink() && !dir.is_symlink(),
        "unexpected Compose journal symlink"
    );
    Ok(dir)
}

fn path(layout: &Layout, project: &str) -> Result<PathBuf> {
    ensure!(
        super::super::project_name(project),
        "invalid Compose project"
    );
    Ok(directory(layout)?.join(format!("{project}.json")))
}

pub(super) fn pending(layout: &Layout) -> Result<Vec<Ticket>> {
    let dir = directory(layout)?;
    if !dir.try_exists()? {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for entry in fs::read_dir(dir)? {
        let file = entry?.path();
        if file.extension().is_some_and(|ext| ext == "json")
            && let Some(name) = file.file_stem().and_then(|stem| stem.to_str())
            && let Some(ticket) = load(layout, name)?
        {
            list.push(ticket);
        }
    }
    Ok(list)
}

fn sync_parent(file: &std::path::Path) -> Result<()> {
    crate::ops::reader::directory(file.parent().context("missing journal directory")?)?
        .sync_all()?;
    Ok(())
}

pub(super) fn load(layout: &Layout, project: &str) -> Result<Option<Ticket>> {
    let file = path(layout, project)?;
    let metadata = match file.symlink_metadata() {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err.into()),
    };
    ensure!(
        metadata.is_file() && metadata.len() <= 4 * 1024 * 1024,
        "invalid Compose recovery file"
    );
    let record: Ticket = serde_json::from_slice(&crate::ops::reader::bytes(file)?)
        .context("cannot read Compose recovery file")?;
    ensure!(
        record.project == project
            && valid_name(&record.service)
            && image(&record.image)
            && image(&record.target)
            && !record.image.contains('@')
            && !record.target.contains('@')
            && check::split(&record.image).0 == check::split(&record.target).0
            && digest(&record.old_id)
            && digest(&record.new_id)
            && record.proof.valid()
            && record.proof.matches_id(&record.new_id)
            && (record.original_binding == record.old_id
                || (record.image == record.target && record.original_binding == record.new_id))
            && hex_id(&record.before_hash)
            && hex_id(&record.after_hash)
            && (1..=100).contains(&record.ids.len())
            && record.ids.iter().all(|id| hex_id(id)),
        "invalid Compose recovery identity"
    );
    Ok(Some(record))
}

impl Ticket {
    pub(super) fn revision(&self) -> Result<String> {
        Ok(crate::auth::sha256_hex(serde_json::to_vec(self)?))
    }

    pub(super) fn next(&self) -> Result<ProjectDocument> {
        self.previous
            .update_image(&self.service, &self.image, &self.target)
    }

    pub(super) fn response(&self) -> Result<Value> {
        Ok(
            json!({"service":self.service, "image":self.image, "target":self.target,
            "old_id":self.old_id,"new_id":self.new_id,"count":self.ids.len(),"switching":self.switching,"revision":self.revision()?}),
        )
    }

    pub(super) fn save(&self, layout: &Layout) -> Result<()> {
        let file = path(layout, &self.project)?;
        ensure!(!file.try_exists()?, "another service update is pending");
        crate::ops::write_atomic(&file, &serde_json::to_vec(self)?)?;
        sync_parent(&file)?;
        Ok(())
    }

    // Recovery must never start or recreate containers if the interruption
    // happened while staging files, before Compose was allowed to run.
    pub(super) fn begin_switch(&mut self, layout: &Layout) -> Result<()> {
        let current = load(layout, &self.project)?.context("missing Compose recovery file")?;
        ensure!(
            !self.switching && current.revision()? == self.revision()?,
            "Compose recovery record changed"
        );
        let file = path(layout, &self.project)?;
        self.switching = true;
        if let Err(err) = crate::ops::write_atomic(&file, &serde_json::to_vec(self)?) {
            self.switching = false;
            return Err(err);
        }
        sync_parent(&file)?;
        Ok(())
    }

    pub(super) fn clear(&self, layout: &Layout) -> Result<()> {
        let current = load(layout, &self.project)?.context("missing Compose recovery file")?;
        ensure!(
            current.revision()? == self.revision()?,
            "Compose recovery record changed"
        );
        let file = path(layout, &self.project)?;
        fs::remove_file(&file)?;
        sync_parent(&file)?;
        Ok(())
    }
}
