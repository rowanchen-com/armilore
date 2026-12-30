//! Commit the runtime observation, template version, installation settings and rollback
//! metadata together. Profile and dashboard edits are independent of service upgrades.
mod container;
pub(crate) mod project_backup;
pub(crate) mod rebuild;
pub(crate) mod rollback;
use super::{AppPackage, CatalogService, ContainerAdvancedConfig, runner::PostRunState};
use anyhow::{Context, Result, ensure};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
struct Configuration {
    version: String,
    params_json: String,
    advanced_json: String,
    compose_yaml: String,
    #[serde(default)]
    bundle: Option<String>,
    #[serde(default)]
    archive_revision: Option<String>,
    #[serde(default)]
    backup_record: Option<i64>,
    #[serde(default)]
    web_ui: Option<String>,
}

impl Configuration {
    fn update_native(&mut self, observed: &Observation<'_>) -> Result<()> {
        let mut fields: BTreeMap<String, String> = serde_json::from_str(&self.params_json)?;
        if let Some(method) = observed.build_method {
            fields.insert("build".into(), method.into());
            if let Some(profile) = observed.build_profile {
                fields.insert("profile".into(), profile.into());
            } else {
                fields.remove("profile");
            }
        }
        self.params_json = serde_json::to_string(&fields)?;
        Ok(())
    }

    fn set_tag(&mut self, tag: &str) -> Result<()> {
        if tag.is_empty() {
            return Ok(());
        }
        let mut p: BTreeMap<String, String> = serde_json::from_str(&self.params_json)?;
        p.insert("tag".into(), tag.into());
        self.params_json = serde_json::to_string(&p)?;
        Ok(())
    }
}

pub(super) struct Observation<'a> {
    pub version: &'a str,
    pub archive_revision: Option<String>,
    pub backup_record: Option<i64>,
    pub state: &'a str,
    pub verified: bool,
    pub tag: Option<&'a str>,
    pub build_method: Option<&'a str>,
    pub build_profile: Option<&'a str>,
    pub bundle: Option<&'a str>,
}

impl CatalogService {
    pub(super) fn commit_action(
        &self,
        package: &AppPackage,
        target: &str,
        action: &str,
        change: PostRunState,
        observed: Observation<'_>,
    ) -> Result<bool> {
        let now = jiff::Timestamp::now().as_second();
        let container = package.is_container();
        let mut next = None;
        let mut web_ui = None;
        let id = match change {
            PostRunState::Install(mut install) => {
                if container && let Some(tag) = observed.tag {
                    install.params.insert("tag".into(), tag.into());
                }
                let (_, pinned) = self.insert_installed_instance(
                    package,
                    observed.version,
                    &install,
                    observed.bundle.context("missing installation recipe")?,
                    observed.state,
                )?;
                return Ok(install.pin_home && !pinned);
            }
            PostRunState::Reconfigure {
                install_id,
                web_ui: address,
                params,
                advanced,
                compose_yaml,
                ..
            } => {
                next = Some(Configuration {
                    version: observed.version.into(),
                    params_json: serde_json::to_string(&params)?,
                    advanced_json: serde_json::to_string(&advanced)?,
                    compose_yaml,
                    bundle: None,
                    web_ui: None,
                    archive_revision: None,
                    backup_record: None,
                });
                if observed.verified {
                    web_ui = address;
                }
                install_id
            }
            PostRunState::Upgrade { install_id, .. }
            | PostRunState::Rebuild { install_id, .. }
            | PostRunState::Rollback { install_id, .. }
            | PostRunState::ServiceStatus { install_id, .. } => install_id,
            PostRunState::Uninstall { install_id, .. } => {
                let id = install_id;
                if observed.verified {
                    ensure!(
                        self.delete_installed_instance(id)?.is_some(),
                        "instance already removed"
                    );
                    return Ok(false);
                }
                id
            }
            PostRunState::NoChange { .. } => return Ok(false),
        };
        self.db.with_conn(|c| {
            let tx = c.unchecked_transaction()?;
            let mut current = tx.query_row(
                "SELECT version,params_json,advanced_json,compose_yaml,web_ui,bundle_digest FROM app_installs
                 WHERE id=?1 AND package=?2 AND name=?3",
                params![id, package.id, target],
                |r| Ok(Configuration {
                    version: r.get(0)?,
                    params_json: r.get(1)?,
                    advanced_json: r.get(2)?,
                    compose_yaml: r.get(3)?,
                    web_ui: Some(r.get(4)?),
                    bundle: Some(r.get(5)?),
                    archive_revision: None,
                    backup_record: None,
                }),
            )?;
            if container && (matches!(action, "upgrade" | "reconfigure" | "rollback") || (action == "rebuild" && observed.archive_revision.is_some())) {
                if !observed.verified {
                    tx.execute(
                        "UPDATE app_installs SET service_status=?2,last_probed_at=?3,updated_at=?3 WHERE id=?1",
                        params![id, observed.state, now],
                    )?;
                    tx.commit()?;
                    return Ok(false);
                }
                let previous_key = format!("previous_config:{id}");
                current.archive_revision.clone_from(&observed.archive_revision);
                current.backup_record = observed.backup_record;
                if action == "rollback" {
                    let raw: String = tx.query_row(
                        "SELECT value FROM settings WHERE key=?1", [&previous_key], |r| r.get(0),
                    ).context("previous deployment record missing")?;
                    let previous: Configuration = serde_json::from_str(&raw)?;
                    web_ui.clone_from(&previous.web_ui);
                    next = Some(previous);
                }
                tx.execute(
                    "INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3)
                     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    params![previous_key, serde_json::to_string(&current)?, now],
                )?;
            }
            let restored_bundle = next.as_ref().and_then(|row| row.bundle.clone());
            if let Some(config) = next {
                current = config;
            }
            if action == "upgrade" && observed.verified {
                observed.version.clone_into(&mut current.version);
                if !container {
                    current.update_native(&observed)?;
                }
            }
            if container && matches!(action, "upgrade" | "reconfigure") {
                current.set_tag(observed.tag.unwrap_or_default())?;
            }
            let changed = tx.execute(
                "UPDATE app_installs SET ignored_update=CASE WHEN version<>?2 THEN '' ELSE ignored_update END,
                 version=?2,params_json=?3,advanced_json=?4,compose_yaml=?5,
                 service_status=?6,last_probed_at=?7,updated_at=?7,web_ui=COALESCE(?8,web_ui) WHERE id=?1",
                params![id, current.version, current.params_json, current.advanced_json, current.compose_yaml,
                    observed.state, now, web_ui],
            )?;
            ensure!(changed == 1, "target instance changed");
            if observed.verified && let Some(hash) = restored_bundle.as_deref().or(observed.bundle) {
                tx.execute(
                    "UPDATE app_installs SET bundle_digest=?2,management_digest=NULL WHERE id=?1",
                    params![id, hash],
                )?;
            }
            tx.commit()?;
            Ok(false)
        })
    }
}
