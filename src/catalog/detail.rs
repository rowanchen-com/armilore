//! Read one localized guide or one pinned Compose file without executing the recipe.
use super::{CatalogService, releases::Release, valid_app_id};
use anyhow::Result;
use std::path::{Path, PathBuf};

#[derive(serde::Serialize)]
pub(crate) struct ComposeTemplate {
    image: String,
    docker_compose: String,
    compose_revision: String,
}

impl CatalogService {
    fn app_source(&self, id: &str) -> Option<PathBuf> {
        if !valid_app_id(id) || id == "shared" {
            return None;
        }
        let dir = self.catalog_dir().join(id);
        (dir.symlink_metadata().ok()?.is_dir()
            && dir.join("data.yml").symlink_metadata().ok()?.is_file())
        .then_some(dir)
    }

    pub(crate) fn app_guide(&self, id: &str, locale: &str) -> Option<String> {
        self.app_source(id).map(|dir| read_guide(&dir, locale))
    }

    pub(crate) fn compose_template(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<ComposeTemplate>> {
        let Some(dir) = self.app_source(id) else {
            return Ok(None);
        };
        let manifest = Self::checked_manifest(id, &dir)?;
        if manifest.raw.deployment != "container" || !manifest.versions.iter().any(|v| v == version)
        {
            return Ok(None);
        }
        let release = Release::read(&dir, version)?;
        let docker_compose = release.compose(&dir)?;
        let compose_revision = release.compose_revision(&docker_compose)?;
        Ok(Some(ComposeTemplate {
            image: release.image,
            docker_compose,
            compose_revision,
        }))
    }
}

/// Try the region, then the base language, then the default English guide.
/// Only normalized two-letter language and region codes enter filenames.
fn read_guide(dir: &Path, locale: &str) -> String {
    let read = |file: &str| {
        let path = dir.join(file);
        if !path.symlink_metadata().ok()?.is_file() {
            return None;
        }
        super::instances::snapshots::read_file(&path, 2 * 1024 * 1024)
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .filter(|s| !s.trim().is_empty())
    };
    let mut parts = locale.split('-');
    let valid = |s: &str| s.len() == 2 && s.bytes().all(|b| b.is_ascii_alphabetic());
    let language = parts
        .next()
        .filter(|s| valid(s))
        .unwrap_or("en")
        .to_ascii_lowercase();
    if let Some(region) = parts.next().filter(|s| valid(s))
        && let Some(guide) = read(&format!(
            "README_{language}-{}.md",
            region.to_ascii_uppercase()
        ))
    {
        return guide;
    }
    read(&format!("README_{language}.md"))
        .or_else(|| read("README.md"))
        .unwrap_or_default()
}
