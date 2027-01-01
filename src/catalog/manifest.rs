//! One decoder for the interactive store and verified package runners.
use super::{
    ActionSpec, CachedManifest, RawManifest, WorkbenchSpec, valid_app_id, valid_release_version,
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

/// A local refresh and a staged checkout must agree on which directories
/// describe apps. A broken package should not simply disappear from the list.
pub(super) fn package_dirs(root: &Path) -> Result<Vec<PathBuf>> {
    let mut packages = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        ensure!(!ty.is_symlink(), "link at root of application catalog");
        if !ty.is_dir() {
            continue;
        }
        let dir = entry.path();
        if !dir.join("data.yml").try_exists()? {
            ensure!(
                !dir.join("run.sh").try_exists()? && !dir.join("versions").try_exists()?,
                "missing data.yml in {}",
                entry.file_name().to_string_lossy()
            );
            continue;
        }
        let name = entry.file_name();
        let id = name.to_str().context("invalid application directory")?;
        ensure!(
            valid_app_id(id) && id != "shared",
            "invalid application directory {id}"
        );
        packages.push(dir);
    }
    packages.sort();
    Ok(packages)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct TemplateTranslation {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    description: String,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub(crate) struct ComposeTemplate {
    id: String,
    name: String,
    category: String,
    description: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    translations: BTreeMap<String, TemplateTranslation>,
    yaml: String,
}

fn valid_locale(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let language = parts.next().unwrap_or_default();
    let region = parts.next();
    language.len() == 2
        && language.bytes().all(|b| b.is_ascii_lowercase())
        && region
            .is_none_or(|value| value.len() == 2 && value.bytes().all(|b| b.is_ascii_uppercase()))
        && parts.next().is_none()
}

pub(crate) fn compose_templates(root: &Path) -> Result<Vec<ComposeTemplate>> {
    let path = root.join("shared/compose.yml");
    if !path.try_exists()? {
        return Ok(Vec::new());
    }
    let meta = path.symlink_metadata()?;
    ensure!(
        root.join("shared").symlink_metadata()?.is_dir() && meta.is_file() && meta.len() <= 2 << 20,
        "invalid Compose catalog"
    );
    let templates: Vec<ComposeTemplate> = yaml_serde::from_slice(&fs::read(path)?)?;
    let mut ids = HashSet::new();
    for item in &templates {
        ensure!(
            valid_app_id(&item.id) && ids.insert(&item.id) && !item.name.trim().is_empty(),
            "invalid or repeated Compose template {}",
            item.id
        );
        ensure!(
            !item.description.trim().is_empty()
                && item
                    .translations
                    .get("zh-CN")
                    .is_some_and(|text| !text.description.trim().is_empty())
                && item.translations.iter().all(|(locale, text)| {
                    valid_locale(locale)
                        && !text.description.trim().is_empty()
                        && text
                            .name
                            .as_ref()
                            .is_none_or(|name| !name.trim().is_empty())
                }),
            "invalid localized Compose template {}",
            item.id
        );
        super::actions::validate_compose_yaml(&item.yaml)
            .with_context(|| format!("template {}", item.id))?;
    }
    Ok(templates)
}

fn expand_choices(actions: &mut [ActionSpec], workbench: Option<&WorkbenchSpec>) -> Result<()> {
    for field in actions.iter_mut().flat_map(|a| &mut a.fields) {
        if field.suggest != "workbench/extensions" {
            continue;
        }
        let wb = workbench.context("extension choices require a workbench")?;
        ensure!(
            field.kind == "multiple" && field.options.is_empty() && !wb.extensions.is_empty(),
            "extension suggestions require an open multiple choice"
        );
        field.manual_on = wb
            .extensions
            .iter()
            .filter(|e| !e.manual_on.is_empty())
            .map(|e| (e.package.clone(), e.manual_on.clone()))
            .collect();
        field.display = wb
            .extensions
            .iter()
            .filter(|e| !e.package.starts_with("builtin/"))
            .map(|e| {
                (
                    e.package.clone(),
                    std::collections::HashMap::from([
                        ("en".to_string(), e.name.clone()),
                        ("zh-CN".to_string(), e.name.clone()),
                    ]),
                )
            })
            .collect();
    }
    Ok(())
}

fn check_actions(actions: &[ActionSpec], id: &str, mode: &str) -> Result<()> {
    let mut names = HashSet::new();
    let versioned = super::versions::versioned_install(actions);
    for action in actions {
        ensure!(
            valid_app_id(&action.id) && names.insert(action.id.as_str()),
            "{id}: invalid or repeated action {}",
            action.id
        );
        let mut fields = HashSet::new();
        for field in &action.fields {
            ensure!(
                super::versions::valid_field_key(&field.key) && fields.insert(field.key.as_str()),
                "{id}: invalid or duplicate field {}",
                field.key
            );
            ensure!(
                !field.install_only
                    || (mode == "container" && action.id == "install" && field.key != "bind"),
                "{id}: install_only requires a container installation parameter"
            );
            let catalog = field.is_release_selector();
            ensure!(
                (field.choices.is_none() || catalog)
                    && (field.key != "version" || catalog)
                    && (!catalog
                        || (matches!(action.id.as_str(), "install" | "upgrade")
                            && field.kind == "select"
                            && field.required
                            && field.key
                                == if mode == "container" {
                                    "tag"
                                } else {
                                    "version"
                                }
                            && field.options.is_empty()
                            && field.default.is_none()
                            && !field.version_default
                            && field.pattern.is_none()))
                    && (!field.version_default
                        || (field.key == "tag"
                            && mode == "container"
                            && field.kind == "text"
                            && field.default.is_none())),
                "{id}: invalid release field {}",
                field.key
            );
            if field.key == "profile" {
                ensure!(
                    matches!(action.id.as_str(), "install" | "upgrade")
                        && field.kind == "multiple"
                        && !field.required
                        && field.default.is_none()
                        && action
                            .fields
                            .iter()
                            .any(|f| f.key == "build" && f.options.iter().any(|s| s == "source")),
                    "{id}: optional build modules require a source build selector"
                );
            }
            if let Some(req) = &field.source_requirements {
                ensure!(
                    matches!(action.id.as_str(), "install" | "upgrade")
                        && field.key == "build"
                        && field.kind == "select"
                        && field.options.iter().any(|option| option == "source"),
                    "{id}: source_requirements require an install or upgrade source build option"
                );
                ensure!(
                    (req.min_ram_mb.is_some() || req.min_disk_mb.is_some())
                        && req.min_ram_mb != Some(0)
                        && req.min_disk_mb != Some(0),
                    "{id}: specify at least one source requirement in positive MiB"
                );
            }
            if !field.option_platforms.is_empty() {
                ensure!(
                    matches!(action.id.as_str(), "install" | "upgrade")
                        && field.kind == "select"
                        && field.choices.is_none()
                        && field
                            .options
                            .iter()
                            .any(|option| !field.option_platforms.contains_key(option))
                        && field.option_platforms.iter().all(|(key, targets)| {
                            field.options.contains(key) && !targets.is_empty()
                        }),
                    "{id}: {} needs a valid set of platform choices and an unrestricted option",
                    field.key
                );
            }
            if field.kind == "password" {
                ensure!(
                    field.default.is_none()
                        && field.options.is_empty()
                        && field.choices.is_none()
                        && field.key != action.resource,
                    "{id}: password fields cannot have defaults or choices"
                );
            }
        }
        // After installation a versioned instance supplies its own version.
        ensure!(
            action.resource.is_empty()
                || (versioned && action.id != "install" && action.resource == "version")
                || fields.contains(action.resource.as_str()),
            "{id}/{}: unknown resource field {}",
            action.id,
            action.resource
        );
    }
    ensure!(names.contains("install"), "{id}: missing install action");
    Ok(())
}

pub(crate) fn read_tuning(root: &Path, key: &str) -> Result<Option<serde_json::Value>> {
    ensure!(valid_app_id(key), "invalid tuning form name");
    let dir = root.join("shared/tuning");
    let path = dir.join(format!("{key}.yml"));
    if !path.try_exists()? {
        return Ok(None);
    }
    let meta = path.symlink_metadata()?;
    ensure!(
        root.join("shared").symlink_metadata()?.is_dir()
            && dir.symlink_metadata()?.is_dir()
            && meta.is_file()
            && meta.len() <= 512 * 1024,
        "invalid tuning form {key}"
    );
    let form: serde_json::Value = yaml_serde::from_slice(&fs::read(path)?)?;
    let groups = form["groups"].as_array().context("missing tuning groups")?;
    for group in groups {
        ensure!(
            group["id"].is_string() && group["label"].is_object(),
            "invalid group in {key}"
        );
        for field in group["fields"]
            .as_array()
            .context("missing tuning fields")?
        {
            ensure!(
                field["key"].is_string() && field["label"].is_object(),
                "invalid field in {key}"
            );
            if let Some(options) = field.get("options") {
                ensure!(
                    options.as_array().is_some_and(|opts| opts
                        .iter()
                        .all(|o| o["value"].is_string() && o["label"].is_object())),
                    "invalid options in {key}"
                );
            }
        }
    }
    if let Some(preset) = form.get("preset") {
        ensure!(preset["values"].is_object(), "invalid preset in {key}");
        for (section, required) in [
            ("scale", "key"),
            ("tiers", "values"),
            ("scenarios", "values"),
        ] {
            if let Some(rows) = preset.get(section) {
                ensure!(
                    rows.as_array().is_some_and(|items| items.iter().all(|row| {
                        if required == "key" {
                            row["key"].is_string()
                        } else {
                            row["values"].is_object()
                        }
                    })),
                    "invalid {section} in {key}"
                );
            }
        }
    }
    Ok(Some(form))
}

fn check_workbench(spec: &WorkbenchSpec, actions: &[ActionSpec]) -> Result<()> {
    let has = |id: &str| actions.iter().any(|a| a.id == id && !a.destructive);
    if let Some(check) = spec.config_check {
        ensure!(
            has("test") && (check != super::ConfigCheck::TestReload || has("reload")),
            "configuration check requires the corresponding package actions"
        );
    }
    ensure!(
        spec.extensions.is_empty() || has("modules"),
        "extension inventory requires a modules action"
    );
    ensure!(
        spec.tuning.is_empty() || valid_app_id(&spec.tuning),
        "invalid tuning form"
    );
    let mut slugs = HashSet::new();
    let mut packages = HashSet::new();
    for ext in &spec.extensions {
        let mut series = HashSet::new();
        ensure!(
            ext.manual_on.iter().all(|line| {
                !ext.package.starts_with("builtin/")
                    && line.split('.').count() == 2
                    && line.split('.').all(|part| {
                        (1..=8).contains(&part.len())
                            && (part == "0" || !part.starts_with('0'))
                            && part.bytes().all(|b| b.is_ascii_digit())
                    })
                    && series.insert(line)
            }),
            "invalid manual selection series for {}",
            ext.slug
        );
        ensure!(
            super::versions::valid_field_key(&ext.slug)
                && !ext.name.trim().is_empty()
                && !ext.package.is_empty()
                && slugs.insert(&ext.slug)
                && packages.insert(&ext.package),
            "invalid extension {}",
            ext.slug
        );
    }
    let mut keys = HashSet::new();
    for field in &spec.tune_fields {
        ensure!(
            !field.key.is_empty() && keys.insert(field.key.as_str()),
            "invalid or repeated workbench field {}",
            field.key
        );
        ensure!(
            (field.format != super::types::SettingFormat::SectionIni
                || !field.section.trim().is_empty())
                && matches!(field.target.as_str(), "" | "primary" | "secondary")
                && (field.target != "secondary" || !spec.secondary_config_path.is_empty()),
            "invalid workbench target"
        );
    }
    let mut paths = std::collections::BTreeSet::new();
    ensure!(
        spec.tune_overrides.len() <= 8,
        "too many tuning override files"
    );
    for layer in &spec.tune_overrides {
        ensure!(
            !layer.fields.is_empty()
                && paths.insert(&layer.path)
                && layer.path.split('/').all(|part| !part.is_empty()
                    && !part.starts_with('.')
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)))
                && !layer.section.contains(['[', ']', '\n', '\r', '\0']),
            "invalid tuning override file"
        );
        for (key, directive) in &layer.fields {
            ensure!(
                spec.tune_fields.iter().any(|f| f.key == *key
                    && matches!(
                        f.format,
                        super::types::SettingFormat::Ini | super::types::SettingFormat::SectionIni
                    ))
                    && !directive.is_empty()
                    && directive
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-[]".contains(&b)),
                "invalid tuning override for {key}"
            );
        }
    }
    Ok(())
}

fn validate_recipe(raw: &RawManifest) -> Result<()> {
    let id = &raw.id;
    let mode = raw.deployment.as_str();
    let arch = &raw.compatibility.architectures;
    ensure!(
        !raw.compatibility.min_panel.is_empty()
            && !arch.is_empty()
            && arch
                .iter()
                .all(|item| matches!(item.as_str(), "amd64" | "arm64"))
            && arch.iter().collect::<HashSet<_>>().len() == arch.len(),
        "{id}: missing minimum panel version or invalid architectures"
    );
    ensure!(
        matches!(mode, "container" | "standalone")
            && (mode == "container") == (raw.kind == "container"),
        "{id}: invalid deployment for package kind"
    );
    let actions = &raw.actions;
    let lifecycle = &raw.lifecycle;
    let wb = &raw.workbench;
    let inventory = &raw.inventory;
    ensure!(
        matches!(lifecycle.verify.as_str(), "installed" | "running"),
        "{id}: missing verification policy"
    );
    ensure!(
        matches!(lifecycle.upgrade_scope.as_str(), "" | "major" | "series"),
        "{id}: invalid upgrade scope"
    );
    check_actions(actions, id, mode)?;
    if super::web::is_server(&raw.capabilities) {
        ensure!(
            ["test", "reload"]
                .iter()
                .all(|op| actions.iter().any(|a| a.id == *op)),
            "{id}: web servers require test and reload actions"
        );
    }
    if mode == "standalone" {
        let units = wb.as_ref().map_or(&[][..], |w| w.service_units.as_slice());
        ensure!(
            units.len() <= 32
                && units
                    .iter()
                    .all(|unit| crate::host::systemd::valid_unit(&unit.replace("${VERSION}", "1"))),
            "{id}: invalid service unit list"
        );
        if lifecycle.verify == "running"
            || actions
                .iter()
                .any(|a| matches!(a.id.as_str(), "start" | "stop" | "restart"))
        {
            ensure!(!units.is_empty(), "{id}: missing application service units");
        }
    }
    let native_sql =
        mode == "standalone" && raw.capabilities.iter().any(|cap| cap == "database.sql");
    ensure!(
        native_sql == inventory.is_some(),
        "{id}: the SQL inventory belongs to a native SQL database"
    );
    if let Some(view) = inventory {
        for (columns, identifier) in [(&view.columns, "database"), (&view.account_columns, "user")]
        {
            let mut keys = HashSet::new();
            ensure!(
                columns
                    .first()
                    .is_some_and(|column| column.key == identifier)
                    && columns
                        .iter()
                        .all(|column| super::versions::valid_field_key(&column.key)
                            && keys.insert(&column.key)
                            && !column.label.is_empty()),
                "{id}: invalid {identifier} inventory columns"
            );
        }
        ensure!(
            matches!(view.diagnostics.as_str(), "" | "mysql" | "postgres"),
            "{id}: invalid SQL dialect"
        );
    }
    if let Some(view) = inventory
        && (view.sql_import || view.sql_copy)
    {
        ensure!(
            view.sql_import
                && !view.diagnostics.is_empty()
                && actions.iter().any(|a| a.id == "dump"
                    && a.fields.iter().any(|f| f.key == "database" && f.required))
                && actions.iter().any(|a| a.id == "restore"
                    && a.fields
                        .iter()
                        .any(|f| f.key == "archive" && f.required && f.pattern.is_some())),
            "{id}: SQL import requires a native dialect, single-database dump and archive restore"
        );
    }
    if mode == "container"
        && raw
            .capabilities
            .iter()
            .any(|cap| cap == "container.rebuild")
    {
        ensure!(
            ["rebuild", "rollback"]
                .iter()
                .all(|key| actions.iter().any(|a| a.id == *key)),
            "{id}: missing rebuild or rollback action"
        );
    }
    if mode == "container"
        && raw
            .capabilities
            .iter()
            .any(|cap| cap == "container.upgrade_backup")
    {
        ensure!(
            lifecycle.rollback == "automatic_and_manual"
                && raw
                    .capabilities
                    .iter()
                    .any(|cap| cap == "container.rebuild")
                && actions.iter().any(|a| a.id == "upgrade"),
            "{id}: offline backups require upgrade, rebuild and verified rollback"
        );
    }
    if let Some(spec) = wb {
        check_workbench(spec, actions)?;
        if !spec.fastcgi_socket.is_empty() {
            ensure!(
                mode == "standalone"
                    && raw.capabilities.iter().any(|c| c == "runtime.fastcgi")
                    && super::versions::versioned_install(actions)
                    && actions
                        .iter()
                        .all(|a| a.id != "upgrade" || a.resource == "version")
                    && super::fastcgi::valid_socket(&spec.fastcgi_socket),
                "{id}: invalid FastCGI version layout or socket path"
            );
        }
    }
    Ok(())
}

impl CachedManifest {
    pub(super) fn read(dir: &Path) -> Result<Self> {
        let id = dir
            .file_name()
            .and_then(|s| s.to_str())
            .context("invalid application directory")?;
        ensure!(
            valid_app_id(id) && id != "shared" && dir.symlink_metadata()?.is_dir(),
            "invalid application id {id}"
        );
        let path = dir.join("data.yml");
        ensure!(
            path.symlink_metadata()?.is_file(),
            "expected regular manifest for {id}"
        );
        let mut raw: RawManifest = yaml_serde::from_slice(&fs::read(path)?)
            .with_context(|| format!("invalid manifest {id}"))?;
        ensure!(
            raw.id == id && !raw.name.trim().is_empty(),
            "{id}: manifest identity mismatch"
        );
        ensure!(
            raw.schema_version == 1,
            "{id}: unsupported schema {}",
            raw.schema_version
        );
        ensure!(
            valid_release_version(&raw.version)
                && !raw.group.trim().is_empty()
                && matches!(raw.kind.as_str(), "native" | "runtime" | "container"),
            "{id}: invalid version, group or kind"
        );
        expand_choices(&mut raw.actions, raw.workbench.as_ref())?;
        super::web::validate_capabilities(&raw)?;
        let has_runner = dir
            .join("run.sh")
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0);
        ensure!(has_runner, "{id}: missing run.sh");
        validate_recipe(&raw)?;
        let versions = super::releases::load_versions(dir, &raw)?;
        let has_logo = super::LOGO_FILES
            .iter()
            .any(|p| dir.join(p).symlink_metadata().is_ok_and(|m| m.is_file()));
        Ok(Self {
            raw,
            versions,
            has_logo,
        })
    }
}
