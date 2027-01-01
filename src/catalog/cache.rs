//! Two-level cache for parsed catalog manifests and version indexes.
use super::{CachedManifest, CatalogService, ManifestCache, PersistedCatalogIndex, read_versions};
use anyhow::{Context, Result, ensure};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

const MANIFEST_STAT_TTL: Duration = Duration::from_secs(30);
pub(super) type ArchiveIndex = HashMap<String, (Instant, Arc<CachedManifest>)>;

impl CatalogService {
    /// Read-only metadata from a content-addressed bundle. Multiple installed
    /// versions and live log polls share one parse. Executing a script still
    /// always goes through verified_dir, never this cache.
    pub(super) fn archived_metadata(
        &self,
        package: &str,
        digest: &str,
    ) -> Result<Arc<CachedManifest>> {
        if let Ok(index) = self.archives.read()
            && let Some((checked, manifest)) = index.get(digest)
            && checked.elapsed() < MANIFEST_STAT_TTL
        {
            ensure!(manifest.raw.id == package, "bundle package mismatch");
            return Ok(Arc::clone(manifest));
        }
        let dir = self.verified_dir(package, digest)?;
        let manifest = Arc::new(Self::checked_manifest(package, &dir)?);
        if let Ok(mut index) = self.archives.write() {
            index.retain(|_, (checked, _)| checked.elapsed() < MANIFEST_STAT_TTL);
            index.insert(digest.into(), (Instant::now(), Arc::clone(&manifest)));
        }
        Ok(manifest)
    }

    // Hash each manifest and relevant file identity. One maximum mtime misses edits to
    // older packages and nested version changes (including same-second updates).
    fn compute_dir_fingerprint(dir: &Path, packages: &[PathBuf]) -> Result<String> {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        // Earlier indexes dropped source requirements even when present in data.yml.
        hash.update(b"armilore:catalog-index:v2");
        let mut files = Vec::new();
        for p in packages {
            for key in ["data.yml", "run.sh"].into_iter().chain(super::LOGO_FILES) {
                if p.join(key).try_exists()? {
                    files.push(p.join(key));
                }
            }
            for version in read_versions(p)? {
                let version_dir = p.join("versions").join(version);
                files.push(version_dir.join("data.yml"));
                let compose = version_dir.join("docker-compose.yml");
                if compose.try_exists()? {
                    files.push(compose);
                }
            }
        }
        files.sort();
        for path in files {
            let name = path.strip_prefix(dir)?.as_os_str().as_encoded_bytes();
            hash.update((name.len() as u64).to_be_bytes());
            hash.update(name);
            if path
                .file_name()
                .is_some_and(|s| s == "data.yml" || s == "docker-compose.yml" || s == "run.sh")
            {
                if let Ok(meta) = path.symlink_metadata() {
                    anyhow::ensure!(
                        meta.is_file() && meta.len() <= 2 * 1024 * 1024,
                        "invalid catalog file {}",
                        path.display()
                    );
                }
                match fs::read(&path) {
                    Ok(data) => {
                        hash.update((data.len() as u64).to_be_bytes());
                        hash.update(data);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => hash.update([0]),
                    Err(e) => return Err(e.into()),
                }
            }
        }
        Ok(hex::encode(hash.finalize()))
    }

    fn load_l2_index(&self, fp: &str) -> Option<Vec<CachedManifest>> {
        let raw = self.db.get_setting("catalog_index_cache").ok().flatten()?;
        let index: PersistedCatalogIndex = serde_json::from_str(&raw).ok()?;
        (index.fingerprint == fp).then_some(index.entries)
    }

    fn save_l2_index(&self, fp: &str, entries: &[CachedManifest]) {
        let payload = PersistedCatalogIndex {
            fingerprint: fp.into(),
            entries: entries.to_vec(),
        };
        if let Ok(encoded) = serde_json::to_string(&payload) {
            let _ = self.db.set_setting("catalog_index_cache", &encoded);
        }
    }

    pub(super) fn load_cached_manifests(&self) -> Result<Arc<Vec<CachedManifest>>> {
        let catalog_dir = self.catalog_dir();
        let now = Instant::now();

        // L1 Fast path: read lock hit within stat TTL -> zero filesystem syscalls.
        if let Ok(guard) = self.cache.read()
            && let Some(cached) = guard.as_ref()
            && now.duration_since(cached.checked_at) < MANIFEST_STAT_TTL
        {
            return Ok(Arc::clone(&cached.entries));
        }

        if !catalog_dir.try_exists()? {
            let empty = Arc::new(Vec::new());
            if let Ok(mut guard) = self.cache.write() {
                *guard = Some(ManifestCache {
                    fingerprint: String::new(),
                    checked_at: now,
                    entries: Arc::clone(&empty),
                });
            }
            return Ok(empty);
        }

        let packages = super::manifest::package_dirs(catalog_dir)?;
        let fingerprint = Self::compute_dir_fingerprint(catalog_dir, &packages)?;

        // L1 Warm path: directory & manifest mtimes unchanged -> keep parsed YAML in memory.
        if let Ok(mut guard) = self.cache.write()
            && let Some(cached) = guard.as_mut()
            && cached.fingerprint == fingerprint
        {
            cached.checked_at = now;
            return Ok(Arc::clone(&cached.entries));
        }

        // A matching fingerprint lets us reuse the persisted index after restart.
        if let Some(restored) = self.load_l2_index(&fingerprint) {
            let entries = Arc::new(restored);
            if let Ok(mut guard) = self.cache.write() {
                *guard = Some(ManifestCache {
                    fingerprint,
                    checked_at: now,
                    entries: Arc::clone(&entries),
                });
            }
            return Ok(entries);
        }

        // Cold/invalidated path: parse manifests once, warm L1 RAM cache and persist L2 SQLite index.
        // A bad manifest cannot turn a partial index into a healthy cache hit.
        let parsed = packages
            .iter()
            .map(|path| {
                CachedManifest::read(path).with_context(|| {
                    format!(
                        "invalid package {}",
                        path.file_name().unwrap_or_default().to_string_lossy()
                    )
                })
            })
            .collect::<Result<Vec<_>>>()?;

        self.save_l2_index(&fingerprint, &parsed);
        let entries = Arc::new(parsed);
        if let Ok(mut guard) = self.cache.write() {
            *guard = Some(ManifestCache {
                fingerprint,
                checked_at: now,
                entries: Arc::clone(&entries),
            });
        }
        Ok(entries)
    }
}
