//! JSON hooks are fixed by the panel, not by URL parameters or manifest input.
use super::{
    instance_package,
    paths::{self, Target},
};
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy)]
pub(crate) enum Feature {
    Metrics,
    Modules,
    Guard,
    FpmStatus,
    Extensions,
}

impl Feature {
    fn hook(self) -> (&'static str, &'static str) {
        match self {
            Self::Metrics => ("web.stub_status", "status-metrics"),
            Self::Modules => ("web.modules", "modules-list"),
            Self::Guard => ("web.https_guard", "https-guard-get"),
            Self::FpmStatus => ("runtime.fastcgi", "fpm-status"),
            Self::Extensions => ("runtime.extensions", "extensions-list"),
        }
    }

    fn resolve(self, state: &AppState, package: &str, id: i64) -> Result<Target> {
        let target = paths::resolve(state, package, id)?.context("missing workbench")?;
        let (cap, _) = self.hook();
        ensure!(
            target.capabilities.iter().any(|c| c == cap),
            "instance does not provide {cap}"
        );
        if matches!(self, Self::FpmStatus) {
            ensure!(
                !target.spec.global_config_path.is_empty(),
                "update the runtime recipe to read FPM status"
            );
        }
        Ok(target)
    }
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct HttpsGuard {
    anti_hijack: bool,
    reject_default_handshake: bool,
    custom_port_redirect: bool,
}

#[derive(Deserialize, Serialize)]
struct Metrics {
    active: u64,
    accepts: u64,
    handled: u64,
    requests: u64,
    reading: u64,
    writing: u64,
    waiting: u64,
}

#[derive(Deserialize, Serialize)]
struct Module {
    name: String,
    build_mode: String,
    status: String,
    enabled: bool,
    files: Vec<String>,
    description: std::collections::BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
struct Inventory {
    core: Vec<String>,
    #[serde(skip_deserializing)]
    presets: Vec<crate::catalog::types::ExtensionPreset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    loaded: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    builtin: Option<Vec<String>>,
    extensions: Vec<Extension>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ExtensionOrigin {
    Builtin,
    Core,
    Official,
    ThirdParty,
    Pie,
}

#[derive(Deserialize, Serialize)]
struct Extension {
    name: String,
    module: String,
    category: String,
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<ExtensionOrigin>,
    installed: bool,
    removable: bool,
    supported: bool,
    pie: Option<String>,
}

pub(crate) async fn query_feature(state: &AppState, id: i64, feature: Feature) -> Result<Value> {
    let package = instance_package(state, id)?;
    let _app = crate::ops::lock_resource(&format!("app:{package}")).await;
    let _checkout = crate::catalog::checkout_lock().read().await;
    let target = feature.resolve(state, &package, id)?;
    if matches!(feature, Feature::FpmStatus | Feature::Extensions) {
        ensure!(
            target.inspect().await?.status == "running",
            "start the runtime first"
        );
    }
    let output = target.invoke(state, feature.hook().1, &[]).await?;
    let result = match feature {
        Feature::FpmStatus => super::fastcgi::status(&output)?,
        Feature::Metrics => serde_json::to_value(serde_json::from_slice::<Metrics>(&output)?)?,
        Feature::Guard => serde_json::to_value(serde_json::from_slice::<HttpsGuard>(&output)?)?,
        Feature::Modules => {
            let modules: Vec<Module> = serde_json::from_slice(&output)?;
            ensure!(
                modules
                    .iter()
                    .all(|m| matches!(m.status.as_str(), "ready" | "pending" | "failed")),
                "invalid module status"
            );
            serde_json::to_value(modules)?
        }
        Feature::Extensions => {
            let mut inventory: Inventory = serde_json::from_slice(&output)?;
            if target.applies_presets {
                let catalog = target
                    .spec
                    .extensions
                    .as_ref()
                    .context("missing extension catalog")?;
                inventory.presets = catalog.presets_for(&target.version);
                inventory.presets.retain(|p| {
                    p.extensions.iter().all(|n| {
                        inventory
                            .extensions
                            .iter()
                            .any(|e| e.name == *n && e.supported && e.kind == "prebuilt")
                    })
                });
            }
            ensure!(
                inventory.extensions.iter().all(|e| {
                    let locked = e.kind == "core"
                        || matches!(
                            e.origin,
                            Some(ExtensionOrigin::Builtin | ExtensionOrigin::Core)
                        )
                        || inventory.core.contains(&e.name);
                    matches!(e.kind.as_str(), "core" | "prebuilt" | "pie")
                        && !(locked && e.removable)
                }),
                "invalid extension inventory"
            );
            serde_json::to_value(inventory)?
        }
    };
    Ok(result)
}

pub(crate) async fn set_guard(state: &AppState, id: i64, guard: HttpsGuard) -> Result<HttpsGuard> {
    let package = instance_package(state, id)?;
    let _app = crate::ops::lock_resource(&format!("app:{package}")).await;
    let _checkout = crate::catalog::checkout_lock().read().await;
    let target = Feature::Guard.resolve(state, &package, id)?;
    let _deployment = crate::catalog::instances::deployment_locks(None, true).await;
    crate::sites::apply::check_provider_sites(state, &package, id).await?;
    let redirects = crate::sites::apply::prepare_guard_redirects(
        state,
        &package,
        id,
        guard.anti_hijack || guard.reject_default_handshake,
        guard.custom_port_redirect,
    )?;
    let flags = [
        ("ARG_ANTI_HIJACK", guard.anti_hijack),
        (
            "ARG_REJECT_DEFAULT_HANDSHAKE",
            guard.reject_default_handshake,
        ),
        ("ARG_CUSTOM_PORT_REDIRECT", guard.custom_port_redirect),
    ];
    let output = target.invoke(state, "https-guard-set", &flags).await?;
    // The recipe confirms adoption by the new workers before it returns.
    redirects.commit();
    let applied: HttpsGuard = serde_json::from_slice(&output)?;
    ensure!(
        guard == applied,
        "engine returned different HTTPS guard settings"
    );
    Ok(applied)
}
