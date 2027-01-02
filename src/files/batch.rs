use super::{EditRequest, clean_path_str, edit, resolve};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(crate) struct BatchResult {
    processed: usize,
    failures: Vec<Value>,
}

impl BatchResult {
    pub(crate) fn record(&mut self, path: &str, outcome: Result<()>) {
        match outcome {
            Ok(()) => self.processed += 1,
            Err(err) => self
                .failures
                .push(json!({"path": path, "error": err.to_string()})),
        }
    }

    pub(crate) fn summary(self, action: &str) -> Value {
        json!({
            "action": action,
            "total": self.processed + self.failures.len(),
            "processed": self.processed,
            "failed": self.failures.len(),
            "failures": self.failures,
        })
    }
}

#[derive(serde::Deserialize, Default)]
pub(crate) struct BatchRequest {
    pub(crate) action: String,
    pub(crate) paths: Vec<String>,
    #[serde(default)]
    target_dir: String,
    #[serde(default)]
    target_names: HashMap<String, String>,
    #[serde(default)]
    revisions: HashMap<String, String>,
    // Source path -> reviewed destination revision. No wildcard overwrite.
    #[serde(default)]
    replacements: HashMap<String, String>,
    #[serde(default)]
    confirm: bool,
    #[serde(default)]
    pub(crate) background: bool,
}

impl BatchRequest {
    fn validate(&self) -> Result<()> {
        let Self {
            action,
            paths,
            target_dir,
            target_names,
            revisions,
            replacements,
            confirm,
            ..
        } = self;
        let action = if action == "purge" {
            ensure!(
                !self.background && !revisions.is_empty(),
                "permanent deletion requires reviewed revisions"
            );
            "delete"
        } else {
            action.as_str()
        };
        ensure!(
            !paths.is_empty() && paths.len() <= 200,
            "select 1 to 200 items"
        );
        ensure!(
            matches!(action, "delete" | "copy" | "move"),
            "batch action must be delete, copy, or move"
        );
        ensure!(action != "delete" || *confirm, "confirmation required");
        ensure!(
            action == "delete" || !target_dir.trim().is_empty(),
            "target directory required"
        );
        let sources: HashSet<&str> = paths.iter().map(String::as_str).collect();
        ensure!(sources.len() == paths.len(), "duplicate source paths");
        for (parent_index, parent) in paths.iter().enumerate() {
            let parent_path = std::path::Path::new(parent);
            ensure!(
                paths.iter().enumerate().all(|(child_index, child)| {
                    parent_index == child_index
                        || !std::path::Path::new(child).starts_with(parent_path)
                }),
                "select either a directory or its children, not both"
            );
        }
        ensure!(
            action != "delete" || target_names.is_empty(),
            "delete does not accept target names"
        );
        for source in target_names.keys() {
            ensure!(sources.contains(source.as_str()), "unknown rename source");
        }
        ensure!(
            replacements.is_empty() || (self.background && action != "delete" && *confirm),
            "replacement requires confirmation"
        );
        for (source, revision) in replacements {
            ensure!(
                sources.contains(source.as_str()) && !revision.is_empty(),
                "invalid replacement"
            );
        }
        ensure!(
            revisions.is_empty()
                || (revisions.len() == paths.len()
                    && paths.iter().all(|path| revisions
                        .get(path)
                        .is_some_and(|revision| !revision.is_empty()))),
            "missing source file revision"
        );
        Ok(())
    }

    fn destination(&self, state: &AppState) -> Result<std::path::PathBuf> {
        let dir = resolve(state, &self.target_dir, false)?;
        ensure!(dir.is_dir(), "target must be an existing directory");
        Ok(dir)
    }

    fn target(&self, dir: &std::path::Path, raw: &str) -> Result<std::path::PathBuf> {
        let name = match self.target_names.get(raw) {
            Some(name) => {
                super::validate_filename(name)?;
                std::ffi::OsStr::new(name)
            }
            None => std::path::Path::new(raw)
                .file_name()
                .context("invalid entry name")?,
        };
        Ok(dir.join(name))
    }

    pub(crate) fn enqueue(&self, state: AppState, actor: String, ip: String) -> Result<i64> {
        self.validate()?;
        ensure!(
            !matches!(self.action.as_str(), "delete" | "purge") && !self.revisions.is_empty(),
            "review the selected files first"
        );
        let dir = self.destination(&state)?;
        let mut items = Vec::with_capacity(self.paths.len());
        let mut destinations = HashSet::new();
        let sources: HashSet<_> = self.paths.iter().map(String::as_str).collect();
        for raw in &self.paths {
            // Resolve the parent now. The worker verifies each leaf and its
            // revision independently so a vanished file cannot abort its peers.
            let source = super::resolve_mutation(&state, raw, true)?;
            ensure!(clean_path_str(&source) == *raw, super::RevisionConflict);
            let target = self.target(&dir, raw)?;
            let name = clean_path_str(&target);
            ensure!(
                super::resolve_mutation(&state, &name, true)? == target
                    && !sources.contains(name.as_str())
                    && destinations.insert(name),
                "duplicate target or target is also a source"
            );
            let replacement = self.replacements.get(raw).cloned();
            ensure!(
                replacement.is_none() || source.is_file(),
                "only regular files can be replaced"
            );
            items.push(super::copy::Item::new(
                source,
                target,
                self.revisions[raw].clone(),
                replacement,
            )?);
        }
        super::copy::enqueue(state, actor, ip, self.action == "move", dir, items)
    }

    pub(crate) fn run(&self, state: &AppState) -> Result<Value> {
        self.validate()?;
        let mut batch = BatchResult::default();
        let dst_dir = (!matches!(self.action.as_str(), "delete" | "purge"))
            .then(|| self.destination(state))
            .transpose()?;
        for raw in &self.paths {
            let outcome: Result<()> = (|| {
                ensure!(!raw.trim().is_empty(), "path required");
                let target = dst_dir
                    .as_ref()
                    .map(|dir| self.target(dir, raw).map(|target| clean_path_str(&target)))
                    .transpose()?
                    .unwrap_or_default();
                let req = EditRequest {
                    action: self.action.clone(),
                    path: raw.clone(),
                    target,
                    revision: self.revisions.get(raw).cloned().unwrap_or_default(),
                    confirm: self.confirm,
                    ..Default::default()
                };
                edit(state, &req)?;
                Ok(())
            })();
            batch.record(raw, outcome);
        }
        Ok(batch.summary(&self.action))
    }
}

#[cfg(test)]
mod tests {
    use super::BatchRequest;
    use crate::catalog::CatalogService;
    use crate::config::{Layout, PanelConfig};
    use crate::db::Database;
    use crate::files::{
        add_favorite, delete_favorite, directory_size, list_favorites, search_workspace,
    };
    use crate::state::AppState;
    use crate::telemetry::TelemetryService;
    use std::fs;
    use std::sync::{Arc, RwLock};

    #[tokio::test]
    async fn search_dir_size_and_batch_delete_work_safely() {
        let root =
            std::env::temp_dir().join(format!("armilore-fsadv-{}", uuid::Uuid::new_v4().simple()));
        let layout = Layout::new(&root);
        layout.ensure_dirs().unwrap();
        let db = Database::open(&layout.db_path()).unwrap();
        let state = AppState {
            layout: layout.clone(),
            config: Arc::new(RwLock::new(PanelConfig::default())),
            db: db.clone(),
            telemetry: TelemetryService::new(db.clone()).expect("telemetry initialization"),
            catalog: CatalogService::new(&layout, db),
            listen_addr: ([127, 0, 0, 1], 18080).into(),
            panel_tls: None,
        };

        let work = root.join("sites").join("demo");
        fs::create_dir_all(&work).unwrap();
        let f1 = work.join("nginx.conf");
        let f2 = work.join("app.env");
        fs::write(&f1, "server_name armilore.test;\n").unwrap();
        fs::write(&f2, "APP_KEY=needle_secret_value\n").unwrap();

        let hit = search_workspace(
            &state,
            &work.to_string_lossy(),
            "needle_secret",
            true,
            false,
            50,
        )
        .unwrap();
        assert_eq!(hit["count"], 1);
        assert_eq!(hit["items"][0]["match_type"], "content");

        let sz = directory_size(&state, &work.to_string_lossy(), || false).unwrap();
        assert!(sz["bytes"].as_u64().unwrap() > 40);
        assert_eq!(sz["files"], 2);

        let fav_id = add_favorite(&state, "Demo Site", &work.to_string_lossy()).unwrap();
        assert_eq!(list_favorites(&state).unwrap().len(), 1);
        delete_favorite(&state, fav_id).unwrap();
        assert_eq!(list_favorites(&state).unwrap().len(), 0);

        let batch = BatchRequest {
            action: "delete".into(),
            paths: vec![
                f1.to_string_lossy().into_owned(),
                f2.to_string_lossy().into_owned(),
            ],
            confirm: true,
            ..Default::default()
        }
        .run(&state)
        .unwrap();
        assert_eq!(batch["processed"], 2);
        assert!(!f1.exists() && !f2.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
