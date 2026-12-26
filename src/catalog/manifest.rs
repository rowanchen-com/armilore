//! One decoder for the interactive store, retained runners and staged updates.
use super::{
    ActionSpec, AppPackage, CachedManifest, RawManifest, WorkbenchSpec, actions::PreparedAction,
    read_versions, valid_app_id, valid_version_segment,
};
use anyhow::{Context, Result, ensure};
use std::{collections::HashSet, fs, path::Path};

fn check_actions(actions: &[ActionSpec], id: &str) -> Result<()> {
    let mut names = HashSet::new();
    for action in actions {
        ensure!(
            valid_app_id(&action.id) && names.insert(action.id.as_str()),
            "{id}: invalid or repeated action {}",
            action.id
        );
        let mut fields = HashSet::new();
        for field in &action.fields {
            ensure!(
                !field.key.is_empty()
                    && field
                        .key
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
                    && fields.insert(field.key.as_str()),
                "{id}: invalid or duplicate field {}",
                field.key
            );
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
        ensure!(
            action.resource.is_empty() || fields.contains(action.resource.as_str()),
            "{id}: resource must be an action field"
        );
    }
    ensure!(names.contains("install"), "{id}: missing install action");
    Ok(())
}

fn check_workbench(spec: &WorkbenchSpec) -> Result<()> {
    let mut keys = HashSet::new();
    for field in &spec.tune_fields {
        ensure!(
            !field.key.is_empty() && keys.insert(field.key.as_str()),
            "invalid or repeated workbench field {}",
            field.key
        );
        ensure!(
            matches!(
                field.format.as_str(),
                "nginx"
                    | "ini"
                    | "php_ini"
                    | "postgres"
                    | "postgresql"
                    | "directive"
                    | "section_ini"
            ),
            "unsupported workbench format {}",
            field.format
        );
        ensure!(
            matches!(field.target.as_str(), "" | "primary" | "secondary")
                && (field.target != "secondary" || !spec.secondary_config_path.is_empty()),
            "invalid workbench target"
        );
    }
    Ok(())
}

/// The release directory and image tag are distinct. A custom tag uses an existing
/// Compose template; it must never become a filesystem path.
pub(crate) fn select_template(
    pkg: &AppPackage,
    dir: &Path,
    requested: &str,
    prepared: &mut PreparedAction,
) -> Result<()> {
    if pkg.deployment != "container" && pkg.kind != "container" {
        return Ok(());
    }
    let tag = prepared.env.get("ARG_TAG").cloned().unwrap_or_default();
    let version = [requested, tag.as_str()]
        .into_iter()
        .find(|v| pkg.versions.iter().any(|s| s.as_str() == *v))
        .or_else(|| pkg.versions.first().map(String::as_str))
        .context("missing Compose template")?;
    ensure!(valid_version_segment(version), "invalid release directory");
    let path = dir.join("versions").join(version).join("data.yml");
    let data: yaml_serde::Value = yaml_serde::from_slice(
        &fs::read(&path)
            .with_context(|| format!("unreadable release metadata: {}", path.display()))?,
    )?;
    if tag.is_empty() || tag == version {
        let image = data["image"]
            .as_str()
            .context("image missing in release metadata")?;
        let (_, image_tag) = image.rsplit_once(':').context("image has no tag")?;
        ensure!(
            !image_tag.is_empty()
                && image_tag
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
            "invalid release image tag"
        );
        prepared.env.insert("ARG_TAG".into(), image_tag.to_owned());
    }
    prepared.selected_version = version.to_owned();
    Ok(())
}

// Match catalogcheck's standalone matrix, including the implicit tag on older manifests.
fn standalone_tag(id: &str, version: &str, data: &yaml_serde::Value) -> Result<String> {
    let prefix = format!("pkg-{id}");
    let tag = match data.get("release_tag") {
        None | Some(yaml_serde::Value::Null) => "",
        Some(value) => value.as_str().context("expected a release tag string")?,
    };
    let tag = if tag.is_empty() {
        format!("{prefix}-{version}")
    } else {
        tag.to_owned()
    };
    ensure!(
        tag.len() <= 128
            && (tag == prefix || tag.starts_with(&format!("{prefix}-")))
            && !tag.contains("..")
            && !tag.ends_with('.')
            && !tag.ends_with(".lock")
            && tag
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "{id}/{version}: invalid release tag"
    );
    Ok(tag)
}

pub(super) struct RuntimeRelease {
    pub tag: String,
    pub source_sha256: Option<String>,
}

pub(super) fn runtime_release(
    pkg: &AppPackage,
    dir: &Path,
    version: &str,
) -> Result<Option<RuntimeRelease>> {
    if pkg.deployment != "standalone" || pkg.versions.is_empty() {
        return Ok(None);
    }
    ensure!(
        valid_version_segment(version) && pkg.versions.iter().any(|v| v == version),
        "{}: undeclared package version {version}",
        pkg.id
    );
    let path = dir.join("versions").join(version).join("data.yml");
    ensure!(
        path.symlink_metadata()?.is_file(),
        "invalid version manifest"
    );
    let data: yaml_serde::Value = yaml_serde::from_slice(&fs::read(path)?)?;
    ensure!(
        data["version"].as_str() == Some(version),
        "version mismatch"
    );
    let source_sha256 = data
        .get("source_sha256")
        .map(|value| {
            let hash = value.as_str().context("expected source_sha256 string")?;
            ensure!(
                hash.len() == 64
                    && hash
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
                "invalid source_sha256"
            );
            Ok::<_, anyhow::Error>(hash.to_owned())
        })
        .transpose()?;
    Ok(Some(RuntimeRelease {
        tag: standalone_tag(&pkg.id, version, &data)?,
        source_sha256,
    }))
}

impl CachedManifest {
    pub(super) fn read(dir: &Path, strict: bool) -> Result<Self> {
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
            raw.schema_version == 1 || (!strict && raw.schema_version == 0),
            "{id}: unsupported schema {}",
            raw.schema_version
        );
        let has_runner = dir
            .join("run.sh")
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0);
        if strict || raw.schema_version == 1 {
            ensure!(has_runner, "{id}: missing run.sh");
            let mut deployments = HashSet::new();
            for (mode, actions, lifecycle, wb) in std::iter::once((
                &raw.deployment,
                &raw.actions,
                &raw.lifecycle,
                &raw.workbench,
            ))
            .chain(
                raw.alternatives
                    .iter()
                    .map(|a| (&a.deployment, &a.actions, &a.lifecycle, &a.workbench)),
            ) {
                ensure!(
                    matches!(mode.as_str(), "container" | "standalone" | "system")
                        && deployments.insert(mode),
                    "{id}: invalid or repeated deployment"
                );
                ensure!(
                    matches!(lifecycle.verify.as_str(), "installed" | "running"),
                    "{id}: missing verification policy"
                );
                ensure!(
                    matches!(lifecycle.upgrade_scope.as_str(), "" | "major" | "series")
                        && (lifecycle.upgrade_scope.is_empty() || mode == "standalone"),
                    "{id}: invalid upgrade scope"
                );
                check_actions(actions, id)?;
                if let Some(spec) = wb {
                    check_workbench(spec)?;
                }
            }
        }
        let versions = read_versions(dir);
        ensure!(
            raw.deployment != "container" || !versions.is_empty(),
            "{id}: missing container version template"
        );
        let mut default = None;
        let mut release_tags = HashSet::new();
        for version in &versions {
            let root = dir.join("versions").join(version);
            let meta = root.join("data.yml");
            if !meta.is_file() && raw.schema_version == 0 && !strict {
                continue;
            }
            ensure!(
                meta.symlink_metadata()?.is_file(),
                "{id}/{version}: version metadata must be a regular file"
            );
            let data: yaml_serde::Value = yaml_serde::from_slice(&fs::read(&meta)?)?;
            if strict {
                let mut files = HashSet::new();
                for f in data
                    .get("files")
                    .and_then(yaml_serde::Value::as_sequence)
                    .into_iter()
                    .flatten()
                {
                    let name = f.as_str().context("invalid asset name")?;
                    ensure!(
                        valid_version_segment(name)
                            && name != "data.yml"
                            && files.insert(name)
                            && root.join(name).symlink_metadata()?.is_file(),
                        "{id}/{version}: invalid or duplicate asset {name}"
                    );
                }
                for file in fs::read_dir(&root)? {
                    let item = file?;
                    let name = item.file_name();
                    let name = name.to_str().context("invalid release filename")?;
                    ensure!(
                        name == "data.yml" || files.contains(name),
                        "{id}/{version}: undeclared asset {name}"
                    );
                }
            }
            ensure!(
                data["version"].as_str() == Some(version.as_str()),
                "{id}/{version}: invalid version metadata"
            );
            if raw.deployment == "standalone" {
                let tag = standalone_tag(id, version, &data)?;
                ensure!(release_tags.insert(tag), "{id}: duplicate release tag");
            }
            if data["default"].as_bool() == Some(true) {
                ensure!(
                    default.replace(version.clone()).is_none(),
                    "{id}: multiple default versions"
                );
            }
            if raw.deployment == "container" {
                ensure!(
                    data["image"].as_str().is_some_and(|s| !s.is_empty()),
                    "{id}/{version}: missing image"
                );
                let compose = root.join("docker-compose.yml");
                ensure!(
                    compose.symlink_metadata()?.is_file(),
                    "expected a regular compose file"
                );
                let services: yaml_serde::Value = yaml_serde::from_slice(&fs::read(compose)?)?;
                ensure!(
                    services["services"]
                        .as_mapping()
                        .is_some_and(|s| !s.is_empty()),
                    "{id}/{version}: invalid Compose services"
                );
            }
        }
        if let Some(selected) = default.as_ref().or_else(|| versions.first()) {
            for action in &mut raw.actions {
                for field in &mut action.fields {
                    if field.version_default || field.choices.as_deref() == Some("catalog/versions")
                    {
                        field.default = Some(selected.clone());
                    }
                }
            }
        }
        let has_logo = ["logo.svg", "logo.png"]
            .iter()
            .any(|p| dir.join(p).symlink_metadata().is_ok_and(|m| m.is_file()));
        Ok(Self {
            raw,
            versions,
            has_logo,
            has_runner,
        })
    }
}
