//! Keep the installed package's runner, version templates and shared library independent
//! of the mutable store checkout. The digest identifies local bytes, not publisher trust.
use super::{CachedManifest, CatalogService, valid_app_id};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 4096;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

fn valid_digest(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn collect(base: &Path, relative: &Path, files: &mut Vec<PathBuf>, depth: usize) -> Result<()> {
    ensure!(depth <= 16, "package tree too deep");
    let path = base.join(relative);
    let meta = path.symlink_metadata()?;
    if meta.is_file() {
        ensure!(files.len() < MAX_FILES, "package has too many files");
        files.push(relative.to_path_buf());
    } else {
        ensure!(
            meta.is_dir(),
            "package contains a link or special file: {}",
            relative.display()
        );
        for child in fs::read_dir(path)? {
            let entry = child?;
            if entry.file_name() == ".git" {
                continue;
            }
            collect(base, &relative.join(entry.file_name()), files, depth + 1)?;
        }
    }
    Ok(())
}

pub(super) fn digest_tree(base: &Path, id: &str, dest: Option<&Path>) -> Result<String> {
    let mut files = Vec::new();
    collect(base, Path::new(id), &mut files, 0)?;
    if base.join("shared").try_exists()? {
        collect(base, Path::new("shared"), &mut files, 0)?;
    }
    files.sort();
    let mut total = 0;
    let mut hash = Sha256::new();
    for file in files {
        let source = base.join(&file);
        let meta = source.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() <= MAX_BYTES - total,
            "invalid or oversized package file"
        );
        let data = super::instances::snapshots::read_file(&source, MAX_BYTES - total)?;
        ensure!(
            data.len() as u64 == meta.len(),
            "package changed during copy"
        );
        total += meta.len();
        let name = file
            .to_str()
            .context("package contains a non-UTF8 filename")?
            .replace('\\', "/");
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update(meta.len().to_be_bytes());
        hash.update(&data);
        if let Some(dir) = dest {
            let new = dir.join(&file);
            fs::create_dir_all(new.parent().context("missing package directory")?)?;
            fs::write(&new, &data)?;
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = if meta.permissions().mode() & 0o111 != 0 {
                    0o700
                } else {
                    0o600
                };
                fs::set_permissions(&new, fs::Permissions::from_mode(mode))?;
            }
        }
    }
    Ok(hex::encode(hash.finalize()))
}

impl CatalogService {
    /// An administrator may adopt a new recipe for the *same* image and
    /// release. Never silently substitute the live checkout for an installed
    /// runner, or send an archived password to a new non-secret field.
    pub(crate) fn recipe_update(
        &self,
        cfg: &super::InstalledAppConfig,
    ) -> Result<Option<RecipeUpdate>> {
        let id = &cfg.id;
        if !self
            .catalog_dir()
            .join(id)
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir())
        {
            return Ok(None);
        }
        let revision = digest_tree(self.catalog_dir(), id, None)?;
        if revision == self.management_key(id, cfg.install_id)? {
            return Ok(None);
        }
        let package = self.package_for_upgrade(cfg)?;
        if !package.versions.contains(&cfg.version) || cfg.params.get("tag") != Some(&cfg.version) {
            return Ok(None);
        }
        let current = self.management_dir(id, cfg.install_id)?;
        let incoming = self.catalog_dir().join(id);
        let release = super::releases::Release::read(&incoming, &cfg.version)?;
        let mut previous = Self::checked_manifest(id, &current)?.raw;
        let old = previous
            .actions
            .iter_mut()
            .find(|a| a.id == "install")
            .context("missing installation action")?;
        let new = package
            .actions
            .iter()
            .find(|a| a.id == "install")
            .context("missing installation action")?;
        if new.accepts_legacy_password()
            && !old.fields.iter().any(|f| f.key == "root_password")
            && let Some(field) = old
                .fields
                .iter_mut()
                .find(|f| f.key == "password" && f.kind == "password" && f.install_only)
        {
            field.key = "root_password".into();
        }
        if super::releases::Release::read(&current, &cfg.version)?.image != release.image
            || old.fields.iter().any(|f| {
                !new.fields.iter().any(|n| {
                    n.key == f.key && n.kind == f.kind && (!f.install_only || n.install_only)
                })
            })
            || new
                .fields
                .iter()
                .any(|f| f.kind == "password" && !old.fields.iter().any(|n| n.key == f.key))
        {
            return Ok(None);
        }
        Ok(Some(RecipeUpdate {
            revision,
            fields: new.fields.clone(),
            compose: release.compose(&incoming)?,
            package,
        }))
    }

    fn bundle_base(&self) -> PathBuf {
        self.root_dir.join("panel/data/packages")
    }

    pub(super) fn management_key(&self, package: &str, install_id: i64) -> Result<String> {
        self.db.with_conn(|c| {
            let mut stmt = c.prepare_cached(
                "SELECT bundle_digest
                 FROM app_installs WHERE id=?1 AND package=?2",
            )?;
            Ok(stmt.query_row(rusqlite::params![install_id, package], |row| row.get(0))?)
        })
    }

    pub(super) fn verified_dir(&self, id: &str, key: &str) -> Result<PathBuf> {
        ensure!(
            valid_app_id(id) && id != "shared",
            "invalid application identifier"
        );
        ensure!(valid_digest(key), "invalid package digest");
        let dir = self.bundle_base().join(key);
        ensure!(dir.symlink_metadata()?.is_dir(), "missing package archive");
        ensure!(
            digest_tree(&dir, id, None)? == key,
            "installed package archive changed: {id}"
        );
        Ok(dir.join(id))
    }

    /// Installed actions always use the local bundle captured at installation or upgrade.
    pub(crate) fn management_dir(&self, id: &str, install_id: i64) -> Result<PathBuf> {
        let key = self.management_key(id, install_id)?;
        self.verified_dir(id, &key)
    }

    /// Publish by rename. A failed refresh leaves the old archive referenced.
    pub(crate) fn capture_bundle(&self, id: &str) -> Result<(PathBuf, String)> {
        ensure!(
            valid_app_id(id) && id != "shared",
            "invalid package identifier"
        );
        let base = self.bundle_base();
        fs::create_dir_all(&base)?;
        ensure!(
            base.symlink_metadata()?.is_dir(),
            "invalid package cache directory"
        );
        let staging = Staging(base.join(format!(".stage-{}", uuid::Uuid::new_v4())));
        fs::create_dir(&staging.0)?;
        let key = digest_tree(self.catalog_dir(), id, Some(&staging.0))?;
        let copy = staging.0.join(id);
        Self::checked_manifest(id, &copy)?;
        let target = base.join(&key);
        // Concurrent installation and sync may publish the same digest.
        // A failed rename is safe to reuse only after verifying the winner.
        if let Err(error) = crate::ops::rename_exclusive(&staging.0, &target) {
            if !target.try_exists()? {
                return Err(error.into());
            }
            self.verified_dir(id, &key)?;
        }
        Ok((target.join(id), key))
    }

    pub(super) fn checked_manifest(id: &str, dir: &Path) -> Result<CachedManifest> {
        let manifest = CachedManifest::read(dir)?;
        ensure!(manifest.raw.id == id, "wrong application package");
        Ok(manifest)
    }
}

#[derive(serde::Serialize)]
pub(crate) struct RecipeUpdate {
    pub revision: String,
    pub compose: String,
    fields: Vec<super::types::ActionField>,
    #[serde(skip)]
    pub package: super::AppPackage,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Layout;
    use crate::db::Database;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn retained_bundle_verifies_sha256_and_detects_tampering() {
        let dir = TempDirGuard::new("bundles");
        let layout = Layout::new(&dir.0);
        layout.ensure_dirs().unwrap();

        let catalog_dir = layout.appstore_dir().join("apps");
        let app_dir = catalog_dir.join("demo");
        crate::catalog::fixture_release(&app_dir, "1.0.0");
        fs::write(
            app_dir.join("data.yml"),
            "schema_version: 1\nid: demo\nname: Demo\nversion: '1.0.0'\ngroup: system\nkind: container\ndeployment: container\ncapabilities: [container]\ncompatibility: { min_panel: '0.0.1', architectures: [amd64, arm64] }\nlifecycle:\n  verify: installed\nactions:\n  - id: install\n    fields: []\n",
        )
        .unwrap();
        fs::write(app_dir.join("run.sh"), "#!/usr/bin/env bash\necho ok\n").unwrap();

        let db = Database::open(&layout.db_path()).unwrap();
        let svc = CatalogService::new(&layout, db);

        let (retained, digest) = svc.capture_bundle("demo").unwrap();
        assert_eq!(digest.len(), 64);
        assert_eq!(svc.verified_dir("demo", &digest).unwrap(), retained);

        // Tampering with a single byte inside the retained bundle MUST fail verification immediately.
        fs::write(retained.join("run.sh"), "#!/usr/bin/env bash\necho pwned\n").unwrap();
        assert!(svc.verified_dir("demo", &digest).is_err());
    }
}
