//! Decode version directories once per scan. The installer and the details
//! endpoint use the same metadata and tag rules as the store validator.

use super::{
    AppPackage, RawManifest, actions::PreparedAction, read_versions, valid_release_version,
};
use anyhow::{Context, Result, ensure};
use std::{collections::HashSet, fs, path::Path};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Release {
    version: String,
    #[serde(default)]
    files: Vec<String>,
    pub(super) image: String,
}

impl Release {
    pub(super) fn read(dir: &Path, version: &str) -> Result<Self> {
        ensure!(valid_release_version(version), "invalid release directory");
        let versions = dir.join("versions");
        let release = versions.join(version);
        let path = release.join("data.yml");
        ensure!(
            versions.symlink_metadata()?.is_dir()
                && release.symlink_metadata()?.is_dir()
                && path.symlink_metadata()?.is_file(),
            "invalid release metadata location"
        );
        let data: Self =
            yaml_serde::from_slice(&super::instances::snapshots::read_file(&path, 256 * 1024)?)
                .with_context(|| format!("invalid release metadata: {}", path.display()))?;
        ensure!(
            data.version == version,
            "version mismatch for {}",
            path.display()
        );
        Ok(data)
    }

    fn check_assets(&self, root: &Path) -> Result<()> {
        let mut declared = HashSet::new();
        for name in &self.files {
            ensure!(
                valid_asset_name(name)
                    && name != "data.yml"
                    && declared.insert(name.as_str())
                    && root.join(name).symlink_metadata()?.is_file(),
                "invalid or duplicate asset {name}"
            );
        }
        for file in fs::read_dir(root)? {
            let name = file?.file_name();
            let name = name.to_str().context("invalid release filename")?;
            ensure!(
                name == "data.yml" || declared.contains(name),
                "undeclared asset {name}"
            );
        }
        Ok(())
    }

    pub(super) fn compose(&self, dir: &Path) -> Result<String> {
        let path = dir
            .join("versions")
            .join(&self.version)
            .join("docker-compose.yml");
        ensure!(
            path.symlink_metadata()?.is_file(),
            "expected a regular Compose template"
        );
        Ok(String::from_utf8(super::instances::snapshots::read_file(
            &path,
            256 * 1024,
        )?)?)
    }

    pub(super) fn compose_revision(&self, template: &str) -> Result<String> {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(&(&self.version, &self.image))?);
        hash.update(template.as_bytes());
        Ok(hex::encode(hash.finalize()))
    }

    /// APP_IMAGE_TAG stores the selected version. The template supplies any
    /// flavor suffix, which must also be present on pinned recovery images.
    pub(in crate::catalog) fn deployment_tag(&self, selected: &str) -> Result<String> {
        let suffix = self
            .image_tag()?
            .strip_prefix(&self.version)
            .filter(|tail| tail.is_empty() || tail.starts_with('-'))
            .context("image tag must match the release version")?;
        Ok(format!("{selected}{suffix}"))
    }

    fn image_tag(&self) -> Result<&str> {
        let (image, tag) = self.image.rsplit_once(':').context("image has no tag")?;
        ensure!(
            !image.is_empty()
                && !tag.is_empty()
                && tag.len() <= 128
                && !tag.starts_with(['-', '.'])
                && tag
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
            "invalid release image tag"
        );
        Ok(tag)
    }
}

fn valid_asset_name(name: &str) -> bool {
    let Some((stem, extension)) = name.split_once('.') else {
        return false;
    };
    matches!(extension, "ini" | "conf" | "toml" | "json" | "yml")
        && stem.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && stem
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

pub(super) fn load_versions(dir: &Path, raw: &RawManifest) -> Result<Vec<String>> {
    let versions = read_versions(dir)?;
    let id = &raw.id;
    ensure!(
        versions.contains(&raw.version),
        "{id}: default release {} has no version directory",
        raw.version
    );
    for version in &versions {
        let root = dir.join("versions").join(version);
        let release = Release::read(dir, version).with_context(|| format!("{id}/{version}"))?;
        release
            .check_assets(&root)
            .with_context(|| format!("{id}/{version}"))?;
        release.deployment_tag(version)?;
        ensure!(
            raw.lifecycle.upgrade_scope.is_empty()
                || raw.lifecycle.permits_upgrade(version, version),
            "invalid upgrade scope for {id}/{version}"
        );
        super::actions::validate_compose_yaml(&release.compose(dir)?)
            .with_context(|| format!("{id}/{version}: invalid Compose file"))?;
    }
    Ok(versions)
}

impl AppPackage {
    pub(crate) fn compose_revision(&self, dir: &Path, version: &str) -> Result<String> {
        ensure!(
            self.versions.iter().any(|entry| entry == version),
            "unknown Compose release"
        );
        let release = Release::read(dir, version)?;
        release.compose_revision(&release.compose(dir)?)
    }

    pub(crate) fn resolve_image_tag(
        &self,
        dir: &Path,
        prepared: &mut PreparedAction,
    ) -> Result<()> {
        let tag = prepared.env.get("ARG_TAG").map_or("", String::as_str);
        let version = prepared.selected_version.as_str();
        ensure!(
            tag.is_empty() || tag == version,
            "image version must match a catalog release"
        );
        Release::read(dir, version)?.deployment_tag(version)?;
        prepared.env.insert("ARG_TAG".into(), version.to_owned());
        Ok(())
    }
}
