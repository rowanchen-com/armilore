//! Merge the package's module report with its localized extension catalog.

use super::{Target, hooks::Action, paths};
use crate::{catalog::actions::PreparedAction, state::AppState};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Serialize)]
pub struct ExtensionItem {
    pub slug: String,
    pub name: String,
    pub package: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub manual_on: Vec<String>,
    pub description: HashMap<String, String>,
    pub installed: bool,
    pub core: bool,
    pub manageable: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Origin {
    Core,
    Managed,
    External,
}

pub(crate) async fn list_extensions(
    state: &AppState,
    install_id: i64,
) -> Result<Vec<ExtensionItem>> {
    let app_id = super::native_package(state, install_id)?;
    let _app = crate::ops::lock_resource(&format!("app:{app_id}")).await;
    let _checkout = crate::catalog::checkout_lock().read().await;
    inventory(state, install_id, &app_id).await
}

async fn inventory(state: &AppState, install_id: i64, app_id: &str) -> Result<Vec<ExtensionItem>> {
    let selected = paths::resolve(state, app_id, install_id)?.context("unsupported workbench")?;
    ensure!(
        selected.spec.has_extension_inventory,
        "this instance does not provide an extension inventory"
    );
    selected.extensions(state).await
}

/// Check a migration once per batch, holding the same package lock as an
/// extension task until all selected sites have been processed. Checkout
/// access is only needed for the two inventory reads.
pub(crate) async fn guard_extension_set(
    state: &AppState,
    app_id: &str,
    from: i64,
    to: i64,
    reviewed_missing: &[String],
) -> Result<tokio::sync::OwnedMutexGuard<()>> {
    let guard = crate::ops::lock_resource(&format!("app:{app_id}")).await;
    let _checkout = crate::catalog::checkout_lock().read().await;
    let source = inventory(state, from, app_id).await?;
    let target = inventory(state, to, app_id).await?;
    let covered: HashSet<_> = target
        .iter()
        .filter(|item| item.installed)
        .map(|item| item.slug.as_str())
        .chain(reviewed_missing.iter().map(String::as_str))
        .collect();
    let missing: Vec<_> = source
        .iter()
        .filter(|item| item.installed && !covered.contains(item.slug.as_str()))
        .map(|item| item.name.as_str())
        .collect();
    ensure!(
        missing.is_empty(),
        "target is missing additional extensions ({}), review the migration again",
        missing.join(", ")
    );
    Ok(guard)
}

impl Target {
    pub(super) async fn extensions(&self, state: &AppState) -> Result<Vec<ExtensionItem>> {
        let report = self.run(state, Action::Modules).await?;
        let mut loaded = BTreeMap::new();
        let mut lines = report.lines();
        ensure!(
            lines.next() == Some("extensions-v1"),
            "invalid module inventory header"
        );
        for row in lines {
            let mut fields = row.split('\t');
            let slug = fields.next().unwrap_or_default();
            let name = fields.next().context("missing module name")?;
            let origin = match fields.next() {
                Some("core") => Origin::Core,
                Some("managed") => Origin::Managed,
                Some("external") => Origin::External,
                _ => anyhow::bail!("invalid module origin"),
            };
            ensure!(
                !slug.is_empty()
                    && !name.is_empty()
                    && fields.next().is_none()
                    && loaded
                        .insert(slug.to_owned(), (name.to_owned(), origin))
                        .is_none(),
                "invalid or repeated module"
            );
        }
        ensure!(!loaded.is_empty(), "no module inventory returned");
        let mut items = Vec::new();
        for ext in &self.spec.extensions {
            let origin = loaded.remove(&ext.slug).map(|(_, origin)| origin);
            let builtin = ext.package.starts_with("builtin/");
            if builtin && origin.is_none() {
                continue;
            }
            items.push(ExtensionItem {
                slug: ext.slug.clone(),
                name: ext.name.clone(),
                package: ext.package.clone(),
                manual_on: ext.manual_on.clone(),
                description: ext.description.clone(),
                installed: origin.is_some(),
                core: builtin || origin == Some(Origin::Core),
                manageable: !builtin && matches!(origin, None | Some(Origin::Managed)),
            });
        }
        for (slug, (name, origin)) in loaded {
            items.push(ExtensionItem {
                slug,
                name,
                package: String::new(),
                manual_on: Vec::new(),
                description: HashMap::new(),
                core: origin == Origin::Core,
                installed: true,
                manageable: origin == Origin::Managed,
            });
        }
        items.sort_by(|a, b| {
            b.installed
                .cmp(&a.installed)
                .then_with(|| a.slug.cmp(&b.slug))
        });
        Ok(items)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::catalog) enum ExtensionCheck {
    Before,
    After,
}

/// Run inside the existing application and catalog locks. A task may have
/// waited behind another installation since the operator opened the dialog.
pub(in crate::catalog) async fn verify_extensions(
    state: &AppState,
    package: &str,
    install_id: Option<i64>,
    action: &str,
    prepared: &PreparedAction,
    check: ExtensionCheck,
) -> Result<()> {
    let Some(requested) = prepared.env.get("ARG_EXTENSIONS") else {
        return Ok(());
    };
    let install = match action {
        "add" => true,
        "remove" => false,
        _ => return Ok(()),
    };
    let install_id = install_id.context("extension operation requires an installed instance")?;
    let Some(selected) = paths::resolve(state, package, install_id)? else {
        return Ok(());
    };
    if !selected.spec.has_extension_inventory {
        return Ok(());
    }
    ensure!(
        selected.version == prepared.selected_version,
        "extension target version changed"
    );
    let modules = selected.extensions(state).await?;
    for item in requested.split(',') {
        let key = item.split(':').next().unwrap_or_default();
        let slug = if install {
            // Custom packages outside the catalog verify themselves in the installer.
            let Some(ext) = selected
                .spec
                .extensions
                .iter()
                .find(|ext| ext.package == key)
            else {
                continue;
            };
            ensure!(
                !ext.package.starts_with("builtin/"),
                "{package}: built-in module {}",
                ext.slug
            );
            ext.slug.as_str()
        } else {
            key
        };
        let module = modules.iter().find(|m| m.slug == slug);
        let loaded = module.is_some_and(|m| m.installed);
        match check {
            ExtensionCheck::Before => ensure!(
                module.is_some_and(|m| m.manageable && m.installed != install),
                "{package}: module {slug} changed or is not managed, refresh the inventory"
            ),
            ExtensionCheck::After if install => {
                ensure!(loaded, "{package}: module {slug} was not loaded")
            }
            ExtensionCheck::After => ensure!(!loaded, "{package}: module {slug} is still loaded"),
        }
    }
    Ok(())
}
