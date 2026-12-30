//! Inventory stays available after an uninstall. Restores always require the live
//! installation, but the administrator can export or remove retained records.
use super::{
    AppState, History, InstalledAppConfig, check_dir, delete_entry, directory, inspect, list,
    payloads, read_history,
};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;

#[derive(Serialize)]
pub(crate) struct Summary {
    count: usize,
    size: u64,
    revision: String,
    unavailable: usize,
}

fn summarize(history: &History) -> Summary {
    let mut hash = Sha256::new();
    for entry in &history.entries {
        hash.update(entry.name.as_bytes());
        hash.update(entry.revision.as_bytes());
    }
    Summary {
        count: history.entries.len(),
        size: history.entries.iter().map(|e| e.size).sum(),
        revision: hex::encode(hash.finalize()),
        unavailable: history.unavailable,
    }
}

pub(crate) fn summary(state: &AppState, cfg: &InstalledAppConfig) -> Result<Summary> {
    Ok(summarize(&list(state, cfg)?))
}

pub(crate) struct Cleanup {
    cfg: InstalledAppConfig,
    revision: String,
}

impl Cleanup {
    pub(crate) fn prepare(
        state: &AppState,
        cfg: InstalledAppConfig,
        revision: String,
    ) -> Result<Self> {
        let plan = Self { cfg, revision };
        let history = plan.checked(state)?;
        let root = directory(state, plan.cfg.install_id, false)?
            .context("configuration history unavailable")?;
        for entry in history.entries {
            let (current, manifest) =
                inspect(&root, &entry.name, plan.cfg.install_id, Some(&plan.cfg))?;
            ensure!(
                entry.revision == current.revision,
                "configuration snapshot changed"
            );
            let dir = root.join(&entry.name);
            for file in &manifest.files {
                super::verified_bytes(&dir, file)?;
            }
        }
        Ok(plan)
    }

    fn checked(&self, state: &AppState) -> Result<History> {
        let history = list(state, &self.cfg)?;
        ensure!(
            !history.entries.is_empty()
                && history.unavailable == 0
                && summarize(&history).revision == self.revision,
            "configuration history changed, review the uninstall options again"
        );
        Ok(history)
    }

    pub(crate) fn finish(self, state: &AppState) -> Result<usize> {
        let history = self.checked(state)?;
        let mut removed = 0;
        for entry in history.entries {
            super::remove(state, &self.cfg, &entry.name, &entry.revision)
                .with_context(|| format!("{removed} snapshots removed before cleanup stopped"))?;
            removed += 1;
        }
        if let Some(dir) = directory(state, self.cfg.install_id, false)? {
            // Leave any unrelated or interrupted writes untouched.
            if fs::read_dir(&dir)?.next().is_none() {
                fs::remove_dir(dir)?;
            }
        }
        Ok(removed)
    }
}

pub(crate) fn inventory(state: &AppState) -> Result<History> {
    let mut all = History::default();
    let root = state.layout.backup_dir.join("apps");
    if !root.try_exists()? {
        return Ok(all);
    }
    check_dir(&root)?;
    for item in fs::read_dir(root)? {
        let name = item?.file_name();
        let Some(name) = name.to_str() else { continue };
        let Ok(id) = name.parse::<i64>() else {
            continue;
        };
        if id <= 0 || id.to_string() != name {
            continue;
        }
        match read_history(state, id, None) {
            Ok(history) => {
                all.entries.extend(history.entries);
                all.unavailable += history.unavailable;
            }
            Err(_) => all.unavailable += 1,
        }
    }
    all.entries.sort_unstable_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.name.cmp(&a.name))
            .then_with(|| b.install_id.cmp(&a.install_id))
    });
    Ok(all)
}

pub(crate) fn export(
    state: &AppState,
    id: i64,
    package: &str,
    name: &str,
    revision: &str,
) -> Result<Vec<u8>> {
    let root = directory(state, id, false)?.context("configuration history unavailable")?;
    let (entry, manifest) = inspect(&root, name, id, None)?;
    ensure!(
        entry.package == package && entry.revision == revision,
        "configuration snapshot changed"
    );
    let files = payloads(&root, name, manifest.files)?;
    #[derive(Serialize)]
    struct Export {
        schema: u8,
        snapshot: super::Entry,
        instance: super::Instance,
        files: super::Files,
    }
    let mut writer = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    serde_json::to_writer_pretty(
        &mut writer,
        &Export {
            schema: 1,
            snapshot: entry,
            instance: manifest.instance,
            files,
        },
    )?;
    Ok(writer.finish()?)
}

pub(crate) fn remove(
    state: &AppState,
    id: i64,
    package: &str,
    name: &str,
    revision: &str,
) -> Result<()> {
    let root = directory(state, id, false)?.context("configuration history unavailable")?;
    let (entry, _) = inspect(&root, name, id, None)?;
    ensure!(
        entry.package == package && entry.revision == revision,
        "configuration snapshot changed"
    );
    delete_entry(state, id, None, name, revision)
}
