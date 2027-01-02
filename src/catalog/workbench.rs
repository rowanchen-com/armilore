//! Instance settings and transactional edits to mounted configuration files.
mod capabilities;
mod codec;
pub(crate) use capabilities::{Feature, HttpsGuard, query_feature, set_guard};
mod configuration;
pub(super) use configuration::recovery_source;
pub(crate) use configuration::{Change, RevisionConflict, save_configuration};
mod directives;
mod hooks;
mod overrides;
mod paths;
mod tuning;
mod yaml;

pub(super) use paths::{log_path, resolve_paths};

use super::{ConfigCheck, WorkbenchTuneField};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use paths::Target;
use serde::Serialize;
use std::{collections::BTreeMap, fs};

#[derive(Debug, Serialize)]
pub struct WorkbenchProfile {
    pub version: String,
    pub editable: bool,
    pub check_on_save: bool,
    pub restart_required: bool,
    pub config_revision: String,
    pub config_error: Option<String>,
    pub config_path: String,
    pub config_content: String,
    pub secondary_config_path: String,
    pub secondary_config_content: String,
    pub tune: BTreeMap<String, String>,
    pub tune_sources: BTreeMap<String, String>,
    pub tune_fields: Vec<WorkbenchTuneField>,
    pub tuning_form: Option<serde_json::Value>,
    pub secondary_label: String,
    pub error_log_path: String,
}

fn instance_package(state: &AppState, install_id: i64) -> Result<String> {
    state.db.with_conn(|db| {
        db.query_row(
            "SELECT package FROM app_installs WHERE id=?1 AND deployment='container'",
            [install_id],
            |row| row.get(0),
        )
        .context("Compose instance not found")
    })
}

pub(crate) async fn load_profile(state: &AppState, install_id: i64) -> Result<WorkbenchProfile> {
    let app_id = instance_package(state, install_id)?;
    let _app = crate::ops::lock_resource(&format!("app:{app_id}")).await;
    let _checkout = super::checkout_lock().read().await;
    let selected = paths::resolve(state, &app_id, install_id)?.context("unsupported workbench")?;
    let (primary, secondary, log_path) = selected.paths(state)?;
    let spec = &selected.spec;
    let snapshot = configuration::snapshot(&selected, &primary, secondary.as_deref());
    let config_error = snapshot.as_ref().err().map(|err| format!("{err:#}"));
    let configuration::Snapshot {
        primary: config_content,
        secondary: secondary_config_content,
        revision: config_revision,
        overrides,
    } = snapshot.unwrap_or_default();

    let mut tune = tuning::extract_tune(&config_content, &secondary_config_content, spec);
    let tune_sources = overrides.apply_to_profile(&mut tune);
    let tuning_form = if spec.tuning.is_empty() {
        None
    } else {
        let bundle = selected
            .archive
            .parent()
            .context("missing package directory")?;
        super::manifest::read_tuning(bundle, &spec.tuning)?.map(|mut form| {
            if selected.capabilities.iter().any(|c| c == "web.modules") {
                let declared = |key: &str| spec.tune_fields.iter().any(|f| f.key == key);
                if let Some(groups) = form["groups"].as_array_mut() {
                    groups.retain_mut(|group| {
                        let Some(fields) = group["fields"].as_array_mut() else {
                            return false;
                        };
                        fields.retain(|field| field["key"].as_str().is_some_and(declared));
                        !fields.is_empty()
                    });
                }
                if let Some(values) = form
                    .get_mut("preset")
                    .and_then(|p| p.get_mut("values"))
                    .and_then(|v| v.as_object_mut())
                {
                    values.retain(|key, _| key.starts_with('_') || declared(key));
                }
            }
            form
        })
    };
    let spec = selected.spec;
    Ok(WorkbenchProfile {
        version: selected.version,
        check_on_save: spec.config_check.is_some(),
        restart_required: spec.config_check != Some(ConfigCheck::TestReload),
        editable: config_error.is_none(),
        config_revision,
        config_error,
        config_path: paths::clean_path(&primary),
        config_content,
        secondary_config_path: secondary
            .as_ref()
            .map(|p| paths::clean_path(p))
            .unwrap_or_default(),
        secondary_config_content,
        tune,
        tune_sources,
        tune_fields: spec.tune_fields,
        tuning_form,
        secondary_label: spec.secondary_label,
        error_log_path: paths::clean_path(&log_path),
    })
}

pub(crate) async fn clear_error_log(
    state: &AppState,
    install_id: i64,
    version: &str,
) -> Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let app_id = instance_package(state, install_id)?;
    let _app = crate::ops::lock_resource(&format!("app:{app_id}")).await;
    let _checkout = super::checkout_lock().read().await;
    let path = log_path(state, &app_id, version, install_id)?;
    let log = fs::OpenOptions::new()
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    ensure!(log.metadata()?.is_file(), "no regular log file to clear");
    log.set_len(0)?;
    Ok(())
}
