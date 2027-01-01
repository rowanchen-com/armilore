//! Change the backing volume of one non-Compose container. Only replace the
//! reviewed source, preserving each destination, access mode and subpath.
use super::inventory;
use crate::docker::{engine::Engine, hex_id, valid_name};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::docker) struct Swap {
    pub(in crate::docker) source: String,
    pub(in crate::docker) destination: String,
    source_revision: String,
    destination_revision: String,
}

impl Swap {
    pub(in crate::docker) fn validate(&self) -> Result<()> {
        ensure!(
            valid_name(&self.source)
                && valid_name(&self.destination)
                && self.source != self.destination
                && hex_id(&self.source_revision)
                && hex_id(&self.destination_revision),
            "review both volumes before switching"
        );
        Ok(())
    }

    pub(in crate::docker) async fn check_original(&self, engine: &Engine) -> Result<()> {
        let current = engine.volume(&self.source).await?;
        ensure!(
            inventory::local(&current) && inventory::revision(&current)? == self.source_revision,
            "original volume changed; review its data and mounts"
        );
        Ok(())
    }

    // Do not let Docker implicitly create a missing target or share it with
    // another writer. Even stopped containers count as existing consumers.
    pub(in crate::docker) async fn check(
        &self,
        engine: &Engine,
        candidate: Option<&str>,
    ) -> Result<()> {
        self.check_original(engine).await?;
        let current = engine.volume(&self.destination).await?;
        ensure!(
            inventory::local(&current)
                && inventory::revision(&current)? == self.destination_revision,
            "destination volume changed; refresh and review it"
        );
        let users = inventory::users(engine).await?;
        let mut refs = users
            .get(&self.destination)
            .into_iter()
            .flat_map(|group| group.keys().map(String::as_str));
        ensure!(
            refs.next() == candidate && refs.next().is_none(),
            "destination volume references changed; choose an unused volume"
        );
        Ok(())
    }

    pub(in crate::docker) fn apply(&self, source: &Value, host: &mut Value) -> Result<()> {
        let mut paths = BTreeMap::new();
        for entry in source["Mounts"].as_array().into_iter().flatten() {
            if entry["Type"] == "volume" && entry["Name"] == self.source {
                let path = entry["Destination"]
                    .as_str()
                    .context("missing mount path")?;
                let writable = entry["RW"].as_bool().context("unknown mount access mode")?;
                ensure!(
                    paths.insert(path, writable).is_none(),
                    "ambiguous volume destination"
                );
            }
        }
        ensure!(!paths.is_empty(), "container no longer uses this volume");
        for mount in host["Mounts"].as_array_mut().into_iter().flatten() {
            if mount["Type"] != "volume" || mount["Source"] != self.source {
                continue;
            }
            let path = mount["Target"].as_str().context("missing mount target")?;
            ensure!(
                paths.remove(path) == Some(mount["ReadOnly"] != true),
                "volume path or access mode changed"
            );
            let options = &mount["VolumeOptions"];
            let driver = &options["DriverConfig"];
            ensure!(
                options["NoCopy"] == true
                    && (driver.is_null()
                        || (driver["Name"] == "local"
                            && driver["Options"]
                                .as_object()
                                .is_none_or(serde_json::Map::is_empty)))
                    && options["Labels"]
                        .as_object()
                        .is_none_or(serde_json::Map::is_empty),
                "volume uses custom driver options or creation labels"
            );
            mount["Source"] = json!(self.destination);
        }
        // Legacy -v flags may include SELinux labels. Keep the complete
        // suffix, including the nocopy option added by preserve_volumes.
        for bind in host["Binds"].as_array_mut().into_iter().flatten() {
            let Some((name, rest)) = bind.as_str().and_then(|b| b.split_once(':')) else {
                continue;
            };
            if name != self.source {
                continue;
            }
            let (path, options) = rest.split_once(':').context("missing volume options")?;
            ensure!(
                paths.remove(path).is_some() && options.split(',').any(|s| s == "nocopy"),
                "invalid volume binding"
            );
            *bind = json!(format!("{}:{rest}", self.destination));
        }
        ensure!(paths.is_empty(), "not all mounts could be switched");
        Ok(())
    }
}
