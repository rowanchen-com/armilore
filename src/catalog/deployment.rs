//! Commit the runtime observation, template version, installation settings and rollback
//! metadata together. Profile and dashboard edits are independent of service upgrades.
use super::{AppPackage, CatalogService, ContainerAdvancedConfig, runner::PostRunState};
use anyhow::{Context, Result, ensure};
use rusqlite::{OptionalExtension, params};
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
}

impl Configuration {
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
    pub actual: &'a str,
    pub state: &'a str,
    pub verified: bool,
    pub tag: Option<&'a str>,
    pub build_method: Option<&'a str>,
    pub build_profile: Option<&'a str>,
    pub bundle: Option<&'a str>,
}

impl CatalogService {
    pub(crate) fn rollback_container(&self, id: i64, name: &str) -> Result<Option<String>> {
        let Some(raw) = self.db.get_setting(&format!("previous_config:{id}"))? else {
            return Ok(None);
        };
        let saved: Configuration = serde_json::from_str(&raw)?;
        if let Some(digest) = &saved.bundle {
            let id: String = self.db.with_conn(|c| {
                Ok(c.query_row(
                    "SELECT package FROM app_installs WHERE id=?1 AND name=?2",
                    params![id, name],
                    |r| r.get(0),
                )?)
            })?;
            self.verified_dir(&id, digest)
                .context("previous runner cannot be restored")?;
        }
        let advanced: ContainerAdvancedConfig = serde_json::from_str(&saved.advanced_json)?;
        Ok(Some(if advanced.container_name.trim().is_empty() {
            format!("armilore-{name}")
        } else {
            advanced.container_name.trim().to_string()
        }))
    }

    pub(super) fn commit_action(
        &self,
        package: &AppPackage,
        target: &str,
        action: &str,
        change: PostRunState,
        observed: Observation<'_>,
    ) -> Result<bool> {
        let now = jiff::Timestamp::now().as_second();
        let container = package.deployment == "container" || package.kind == "container";
        let mut next = None;
        let id = match change {
            PostRunState::Install {
                instance_name,
                params,
                advanced,
                compose_yaml,
                pin_home,
            } => {
                let mut params = params;
                if container && let Some(tag) = observed.tag {
                    params.insert("tag".into(), tag.into());
                }
                let (_, pinned) = self.upsert_installed_instance(
                    &package.id,
                    &instance_name,
                    &package.deployment,
                    observed.version,
                    &params,
                    &advanced,
                    &compose_yaml,
                    pin_home,
                    Some(&observed),
                )?;
                return Ok(pin_home && !pinned);
            }
            PostRunState::Reconfigure {
                install_id,
                params,
                advanced,
                compose_yaml,
            } => {
                next = Some(Configuration {
                    version: observed.version.into(),
                    params_json: serde_json::to_string(&params)?,
                    advanced_json: serde_json::to_string(&advanced)?,
                    compose_yaml,
                    bundle: None,
                });
                install_id.context("reconfiguration requires an instance")?
            }
            PostRunState::Upgrade { install_id }
            | PostRunState::ServiceStatus { install_id, .. } => {
                install_id.context("missing service instance")?
            }
            PostRunState::Uninstall { install_id } => {
                let id = install_id.context("missing uninstall instance")?;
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
        self.db.with_conn(|c|{
            let tx=c.unchecked_transaction()?;
            let mut current=tx.query_row(
                "SELECT version,params_json,advanced_json,compose_yaml FROM app_installs
                 WHERE id=?1 AND package=?2 AND name=?3",params![id,package.id,target],
                |r|Ok(Configuration{version:r.get(0)?,params_json:r.get(1)?,advanced_json:r.get(2)?,compose_yaml:r.get(3)?,bundle:None})
            )?;
            let instance_key=format!("instance_bundle:{id}");
            current.bundle=tx.query_row("SELECT value FROM settings WHERE key=?1",[&instance_key],|r|r.get(0)).optional()?;
            let previous_key=format!("previous_config:{id}");
            if container&&matches!(action,"upgrade"|"reconfigure"|"rollback"){
                let saved=serde_json::to_string(&current)?;
                if action=="rollback"{
                    let prior:Option<String>=tx.query_row("SELECT value FROM settings WHERE key=?1",[&previous_key],|r|r.get(0)).optional()?;
                    if let Some(raw)=prior{
                        next=Some(serde_json::from_str(&raw)?);
                    }else if !observed.actual.is_empty(){
                        current.set_tag(observed.actual)?;
                        if package.versions.iter().any(|v|v==observed.actual){current.version=observed.actual.to_owned();}
                    }
                }
                tx.execute("INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3)
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    params![previous_key,saved,now])?;
            }
            let restored_bundle=next.as_ref().and_then(|row|row.bundle.clone());
            if let Some(config)=next{current=config;}
            if action=="upgrade" && (observed.verified||!observed.actual.is_empty()){
                current.version=observed.version.to_owned();
                if !container && let Some(method) = observed.build_method {
                    let mut fields: BTreeMap<String,String> = serde_json::from_str(&current.params_json)?;
                    fields.insert("build".into(),method.into());
                    if let Some(profile @ ("standard" | "extended")) = observed.build_profile {
                        fields.insert("profile".into(),profile.into());
                    }
                    current.params_json=serde_json::to_string(&fields)?;
                }
            }
            if container && matches!(action,"install"|"upgrade"|"reconfigure"){
                current.set_tag(observed.tag.unwrap_or_default())?;
            }
            let changed=tx.execute("UPDATE app_installs SET version=?2,params_json=?3,advanced_json=?4,compose_yaml=?5,
                 service_status=?6,last_probed_at=?7,updated_at=?7 WHERE id=?1",
                 params![id,current.version,current.params_json,current.advanced_json,current.compose_yaml,observed.state,now])?;
            ensure!(changed==1,"target instance changed");
            if let Some(hash)=restored_bundle.as_deref().or(observed.bundle){
                tx.execute("INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3)
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    params![instance_key,hash,now])?;
                tx.execute("INSERT INTO settings(key,value,updated_at) VALUES(?1,?2,?3)
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                    params![format!("installed_bundle:{}",package.id),hash,now])?;
            }
            tx.commit()?;
            Ok(false)
        })
    }
}
