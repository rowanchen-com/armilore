//! Keep the installed package's runner, version templates and shared library independent
//! of the mutable store checkout. The digest identifies local bytes, not publisher trust.
use super::{CachedManifest, CatalogService, valid_app_id};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 4096;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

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

fn digest_tree(base: &Path, id: &str, dest: Option<&Path>) -> Result<String> {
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
        let data = fs::read(&source)?;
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
            #[cfg(unix)]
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
    fn bundle_base(&self) -> PathBuf {
        self.root_dir.join("panel/data/packages")
    }

    /// Only use archived scripts that were captured while the package was installed.
    pub(crate) fn retained_dir(&self, id: &str) -> Result<Option<PathBuf>> {
        ensure!(
            valid_app_id(id) && id != "shared",
            "invalid package identifier"
        );
        let Some(key) = self.db.get_setting(&format!("installed_bundle:{id}"))? else {
            return Ok(None);
        };
        self.verified_dir(id, &key).map(Some)
    }

    pub(crate) fn instance_dir(&self, id: &str, install_id: i64) -> Result<Option<PathBuf>> {
        let Some(key) = self
            .db
            .get_setting(&format!("instance_bundle:{install_id}"))?
        else {
            return self.retained_dir(id);
        };
        self.verified_dir(id, &key).map(Some)
    }

    pub(super) fn verified_dir(&self, id: &str, key: &str) -> Result<PathBuf> {
        ensure!(
            valid_app_id(id) && id != "shared",
            "invalid application identifier"
        );
        ensure!(
            key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid package digest"
        );
        let dir = self.bundle_base().join(key);
        ensure!(dir.symlink_metadata()?.is_dir(), "missing package archive");
        ensure!(
            digest_tree(&dir, id, None)? == key,
            "installed package archive changed: {id}"
        );
        Ok(dir.join(id))
    }

    /// Installed actions keep using the locally verified package until an explicit upgrade.
    /// For older instances without a retained copy, fall back to a validated live directory.
    pub(crate) fn management_dir(&self, id: &str, install_id: i64) -> Result<PathBuf> {
        if let Some(archived) = self.instance_dir(id, install_id)? {
            return Ok(archived);
        }
        let live = self.catalog_dir().join(id);
        Self::checked_manifest(id, &live)?;
        Ok(live)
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
        let key = digest_tree(&self.catalog_dir(), id, Some(&staging.0))?;
        let copy = staging.0.join(id);
        Self::checked_manifest(id, &copy)?;
        let target = base.join(&key);
        if target.try_exists()? {
            ensure!(
                target.symlink_metadata()?.is_dir() && digest_tree(&target, id, None)? == key,
                "package cache integrity failure"
            );
        } else {
            fs::rename(&staging.0, &target)?;
        }
        Ok((target.join(id), key))
    }

    pub(crate) fn service_units(
        &self,
        id: &str,
        install_id: i64,
        deployment: &str,
        version: &str,
    ) -> Result<Vec<String>> {
        let adopted = self.db.with_conn(|c| {
            use rusqlite::OptionalExtension;
            Ok(c.query_row(
                "SELECT service_unit FROM app_installs WHERE id=?1 AND package=?2 AND adopted=1",
                rusqlite::params![install_id, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })?;
        if let Some(unit) = adopted {
            ensure!(crate::adopt::valid_unit(&unit), "invalid adopted unit");
            return Ok(vec![unit]);
        }
        let dir = self.management_dir(id, install_id)?;
        let manifest = Self::checked_manifest(id, &dir)?;
        let raw = &manifest.raw;
        let alt = raw.alternatives.iter().find(|a| a.deployment == deployment);
        let verify = alt.map_or(&raw.lifecycle, |a| &a.lifecycle).verify.as_str();
        // Install verification does not determine whether the installed app has a service.
        let mut names = alt
            .map_or(&raw.workbench, |a| &a.workbench)
            .as_ref()
            .map(|wb| wb.service_units.clone())
            .unwrap_or_default();
        if version.is_empty() && (id == "php" || names.iter().any(|s| s.contains("${VERSION}"))) {
            return Ok(Vec::new());
        }
        // Older package revisions shared a workbench between deployment modes.
        if (names.len() > 1 || names.is_empty()) && id == "php" && !version.is_empty() {
            names = vec![if deployment == "system" {
                format!("php{version}-fpm")
            } else {
                format!("armilore-php{version}-fpm")
            }];
        }
        if (names.len() > 1 || names.is_empty()) && id == "nginx" {
            names = vec![if deployment == "system" {
                "nginx".into()
            } else {
                "armilore-nginx".into()
            }];
        }
        if names.is_empty() && verify == "running" {
            names.push(id.into());
        }
        Ok(names
            .iter()
            .map(|u| u.replace("${VERSION}", version))
            .collect())
    }

    pub(super) fn checked_manifest(id: &str, dir: &Path) -> Result<CachedManifest> {
        let manifest = CachedManifest::read(dir, true)?;
        ensure!(manifest.raw.id == id, "wrong application package");
        Ok(manifest)
    }

    pub(crate) fn package_dir(&self, id: &str) -> Result<PathBuf> {
        ensure!(
            valid_app_id(id) && id != "shared",
            "invalid package identifier"
        );
        let live = self.catalog_dir().join(id);
        if live.symlink_metadata().is_ok_and(|m| m.is_dir())
            && live
                .join("run.sh")
                .symlink_metadata()
                .is_ok_and(|m| m.is_file())
            && live
                .join("data.yml")
                .symlink_metadata()
                .is_ok_and(|m| m.is_file())
        {
            return Ok(live);
        }
        Ok(self.retained_dir(id)?.unwrap_or(live))
    }

    /// Backfill pre-archive installs before their first store sync. Do not auto-run scripts.
    pub(crate) fn retain_existing(&self) -> Result<()> {
        let rows = self.db.with_conn(|c| {
            let mut stmt = c.prepare(
                "SELECT id,package FROM app_installs i WHERE i.adopted=0 AND NOT EXISTS
              (SELECT 1 FROM settings WHERE key='instance_bundle:'||i.id) ORDER BY package,id",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })?;
        let mut captured = std::collections::HashMap::<String, String>::new();
        for (install_id, id) in rows {
            if !valid_app_id(&id) {
                continue;
            }
            if !captured.contains_key(&id) {
                let hash =
                    if let Some(key) = self.db.get_setting(&format!("installed_bundle:{id}"))? {
                        if let Err(e) = self.verified_dir(&id, &key) {
                            tracing::warn!("invalid prior bundle for {id}: {e}");
                            continue;
                        }
                        key
                    } else {
                        if !self.catalog_dir().join(&id).join("run.sh").is_file() {
                            continue;
                        }
                        match self.capture_bundle(&id) {
                            Ok((_, key)) => key,
                            Err(err) => {
                                tracing::warn!("could not retain {id}: {err:#}");
                                continue;
                            }
                        }
                    };
                captured.insert(id.clone(), hash);
            }
            let Some(key) = captured.get(&id) else {
                continue;
            };
            self.db.with_conn(|c|{
                c.execute("INSERT OR IGNORE INTO settings(key,value,updated_at)
                    SELECT 'instance_bundle:'||id,?3,unixepoch() FROM app_installs WHERE id=?1 AND package=?2",
                    rusqlite::params![install_id,id,key])?;
                Ok(())
            })?;
        }
        Ok(())
    }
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

        let catalog_dir = dir.0.join("store");
        let app_dir = catalog_dir.join("demo");
        fs::create_dir_all(&app_dir).unwrap();
        fs::write(
            app_dir.join("data.yml"),
            "schema_version: 1\nid: demo\nname: Demo\nversion: '1.0.0'\ngroup: system\nkind: native\ndeployment: system\nlifecycle:\n  verify: installed\nactions:\n  - id: install\n    fields: []\n",
        )
        .unwrap();
        fs::write(app_dir.join("run.sh"), "#!/usr/bin/env bash\necho ok\n").unwrap();

        let db = Database::open(&layout.db_path()).unwrap();
        let svc = CatalogService::new(catalog_dir, dir.0.clone(), db);

        let (retained, digest) = svc.capture_bundle("demo").unwrap();
        assert_eq!(digest.len(), 64);
        assert_eq!(svc.verified_dir("demo", &digest).unwrap(), retained);

        // Tampering with a single byte inside the retained bundle MUST fail verification immediately.
        fs::write(retained.join("run.sh"), "#!/usr/bin/env bash\necho pwned\n").unwrap();
        assert!(svc.verified_dir("demo", &digest).is_err());
    }
}
