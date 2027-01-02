//! Validate capability contracts in both live catalogs and archived runners.
use super::{
    RawManifest,
    types::{ActionField, ExtensionCatalog, ExtensionPreset},
    valid_app_id, valid_release_version,
    versions::valid_field_key,
};
use anyhow::{Context, Result, ensure};
use std::collections::HashSet;

fn package_name(value: &str) -> bool {
    value.len() <= 128
        && value.split_once('/').is_some_and(|(vendor, name)| {
            [vendor, name].iter().all(|s| {
                s.split(['.', '-', '_']).all(|word| {
                    !word.is_empty()
                        && word
                            .bytes()
                            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                })
            })
        })
}

pub(crate) fn valid_extension(value: &str) -> bool {
    valid_field_key(value) || package_name(value)
}

impl ExtensionCatalog {
    pub(crate) fn presets_for(&self, version: &str) -> Vec<ExtensionPreset> {
        let mut presets = self.presets.clone();
        for preset in &mut presets {
            preset.extensions.retain(|name| {
                self.optional.iter().any(|entry| {
                    entry.name == *name
                        && entry.supported_versions.iter().any(|series| {
                            version
                                .strip_prefix(series.as_str())
                                .is_some_and(|tail| tail.is_empty() || tail.starts_with('.'))
                        })
                })
            });
        }
        presets.retain(|p| !p.extensions.is_empty());
        presets
    }
}

pub(super) fn check_selection(
    field: &ActionField,
    value: &str,
    version: &str,
    catalog: Option<&ExtensionCatalog>,
) -> Result<()> {
    let mut selected = HashSet::new();
    for token in value.split(',') {
        let name = if field.key == "extensions" {
            let catalog = catalog.context("missing extension catalog")?;
            if let Some(ext) = catalog
                .optional
                .iter()
                .find(|e| e.name == token || e.pie.as_deref() == Some(token))
            {
                ensure!(
                    ext.supported_versions.iter().any(|series| version
                        .strip_prefix(series.as_str())
                        .is_some_and(|tail| tail.is_empty() || tail.starts_with('.'))),
                    "unsupported extension for this version"
                );
                ext.name.as_str()
            } else {
                ensure!(
                    package_name(token),
                    "expected an optional extension or a PIE vendor/package"
                );
                token
            }
        } else {
            ensure!(
                field.options.iter().any(|s| s == token),
                "invalid choice for {}",
                field.key
            );
            token
        };
        ensure!(selected.insert(name), "repeated choice in {}", field.key);
    }
    Ok(())
}

pub(super) fn validate(raw: &RawManifest) -> Result<()> {
    let has = |c: &str| raw.capabilities.iter().any(|cap| cap == c);
    let modules = has("web.modules");
    let runtime = has("runtime.extensions");
    ensure!(
        (!(modules || has("web.stub_status") || has("web.https_guard"))
            || super::web::is_server(&raw.capabilities))
            && (!runtime || has("runtime.fastcgi")),
        "capability requires a matching engine or runtime"
    );
    let action = |id: &str| raw.actions.iter().find(|a| a.id == id);
    let install = action("install").context("missing installation form")?;
    let selector = |key: &str| {
        install
            .fields
            .iter()
            .find(|f| f.key == key && f.kind == "multiselect")
    };
    for a in &raw.actions {
        ensure!(
            !matches!(
                a.id.as_str(),
                "status-metrics"
                    | "https-guard-get"
                    | "https-guard-set"
                    | "modules-list"
                    | "extensions-list"
                    | "fpm-status"
            ),
            "internal hooks must not be public actions"
        );
        for f in a.fields.iter().filter(|f| f.kind == "multiselect") {
            let mut keys = HashSet::new();
            let mut selected = HashSet::new();
            ensure!(
                matches!(
                    (a.id.as_str(), f.key.as_str()),
                    ("install", "modules" | "extensions") | ("modules-apply", "modules")
                ) && !f.required
                    && f.install_only == (a.id == "install")
                    && !f.options.is_empty()
                    && f.pattern.is_none()
                    && f.options
                        .iter()
                        .all(|v| valid_field_key(v) && keys.insert(v.as_str()))
                    && f.default.as_deref().is_none_or(|value| value.is_empty()
                        || value
                            .split(',')
                            .all(|v| keys.contains(v) && selected.insert(v))),
                "invalid multiselect field {}",
                f.key
            );
        }
    }
    let apply = action("modules-apply");
    ensure!(
        modules == selector("modules").is_some() && modules == apply.is_some(),
        "inconsistent module capability"
    );
    if let Some(a) = apply {
        let install = selector("modules").context("missing module choices")?;
        ensure!(
            matches!(a.fields.as_slice(), [f] if f.key == "modules" && f.kind == "multiselect"
            && f.options == install.options && f.default.as_deref().unwrap_or_default().is_empty()),
            "inconsistent module choices"
        );
    }
    for id in ["extension-install", "extension-uninstall"] {
        let hook = action(id);
        ensure!(hook.is_some() == runtime, "inconsistent {id} capability");
        if let Some(a) = hook {
            ensure!(
                matches!(a.fields.as_slice(), [f] if f.key == "extension" && f.kind == "text" && f.required),
                "invalid {id} field"
            );
        }
    }
    let inventory = raw.workbench.as_ref().and_then(|w| w.extensions.as_ref());
    // Older pinned runners retain individual extension operations.
    if let Some(apply) = action("extensions-apply") {
        ensure!(
            runtime
                && matches!(apply.fields.as_slice(), [field] if field.key == "preset"
            && field.kind == "text" && field.required && field.default.is_none() && !field.install_only),
            "invalid extension preset action"
        );
    }
    if let Some(wb) = &raw.workbench
        && (!wb.global_config_path.is_empty() || !wb.slow_log_path.is_empty())
    {
        ensure!(
            has("runtime.fastcgi")
                && wb.config_check == Some(super::ConfigCheck::TestReload)
                && !wb.global_config_path.is_empty()
                && !wb.secondary_config_path.is_empty()
                && !wb.slow_log_path.is_empty()
                && wb.slow_log_path != wb.log_path,
            "incomplete FastCGI workbench"
        );
    }
    ensure!(
        runtime == inventory.is_some() && runtime == selector("extensions").is_some(),
        "inconsistent extension capability"
    );
    if let Some(catalog) = inventory {
        let choices = selector("extensions").context("missing extension choices")?;
        let mut names = HashSet::new();
        ensure!(
            !catalog.core.is_empty()
                && catalog
                    .core
                    .iter()
                    .all(|n| valid_field_key(n) && names.insert(n)),
            "invalid core extensions"
        );
        let mut packages = HashSet::new();
        ensure!(
            choices.options.len() == catalog.optional.len(),
            "incomplete extension choices"
        );
        for item in &catalog.optional {
            let mut versions = HashSet::new();
            ensure!(
                valid_field_key(&item.name)
                    && names.insert(&item.name)
                    && choices.options.contains(&item.name)
                    && valid_app_id(&item.category)
                    && !item.description.is_empty()
                    && item
                        .pie
                        .as_ref()
                        .is_none_or(|p| package_name(p) && packages.insert(p))
                    && !item.supported_versions.is_empty()
                    && item
                        .supported_versions
                        .iter()
                        .all(|v| valid_release_version(v)
                            && v.matches('.').count() == 1
                            && versions.insert(v)),
                "invalid optional extension {}",
                item.name
            );
        }
        let mut ids = HashSet::new();
        for preset in &catalog.presets {
            let mut selected = HashSet::new();
            ensure!(
                valid_app_id(&preset.id)
                    && ids.insert(preset.id.as_str())
                    && !preset.label.is_empty()
                    && preset
                        .extensions
                        .iter()
                        .all(|n| choices.options.contains(n) && selected.insert(n))
                    && (preset.id != "default"
                        || preset.extensions.join(",")
                            == choices.default.as_deref().unwrap_or_default()),
                "invalid extension preset {}",
                preset.id
            );
        }
        ensure!(ids.contains("default"), "missing default extension preset");
    }
    Ok(())
}
