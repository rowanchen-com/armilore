//! Two-level cache for parsed catalog manifests and version indexes.
use super::{
    CachedManifest, CatalogService, MANIFEST_STAT_TTL, ManifestCache, PersistedCatalogIndex,
    read_versions,
};
use anyhow::Result;
use std::{fs, path::Path, sync::Arc, time::Instant};

impl CatalogService {
    // Hash each manifest and relevant file identity. One maximum mtime misses edits to
    // older packages and nested version changes (including same-second updates).
    fn compute_dir_fingerprint(dir: &Path) -> Result<String> {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(b"armilore:catalog-index:v2");
        let mut files = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let p = entry.path();
            if !p.join("data.yml").is_file() {
                continue;
            }
            for key in [
                "data.yml", "run.sh", "logo.svg", "logo.png", "icon.svg", "icon.png",
            ] {
                if p.join(key).is_file() {
                    files.push(p.join(key));
                }
            }
            for version in read_versions(&p) {
                let version_dir = p.join("versions").join(version);
                files.push(version_dir.join("data.yml"));
                let compose = version_dir.join("docker-compose.yml");
                if compose.is_file() {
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

    fn load_l2_index(&self, dir: &str, fp: &str) -> Option<Vec<CachedManifest>> {
        let raw = self.db.get_setting("catalog_index_cache").ok().flatten()?;
        let index: PersistedCatalogIndex = serde_json::from_str(&raw).ok()?;
        (index.dir == dir && index.fingerprint == fp).then_some(index.entries)
    }

    fn save_l2_index(&self, dir: &str, fp: &str, entries: &[CachedManifest]) {
        let payload = PersistedCatalogIndex {
            dir: dir.into(),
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
            && cached.dir == catalog_dir
            && now.duration_since(cached.checked_at) < MANIFEST_STAT_TTL
        {
            return Ok(Arc::clone(&cached.entries));
        }

        if !catalog_dir.exists() {
            let empty = Arc::new(Vec::new());
            if let Ok(mut guard) = self.cache.write() {
                *guard = Some(ManifestCache {
                    dir: catalog_dir,
                    fingerprint: String::new(),
                    checked_at: now,
                    entries: Arc::clone(&empty),
                });
            }
            return Ok(empty);
        }

        let fingerprint = Self::compute_dir_fingerprint(&catalog_dir)?;
        let dir_str = catalog_dir.to_string_lossy().replace('\\', "/");

        // L1 Warm path: directory & manifest mtimes unchanged -> keep parsed YAML in memory.
        if let Ok(mut guard) = self.cache.write()
            && let Some(cached) = guard.as_mut()
            && cached.dir == catalog_dir
            && cached.fingerprint == fingerprint
        {
            cached.checked_at = now;
            return Ok(Arc::clone(&cached.entries));
        }

        // L2 Persistent SQLite Cache path (1Panel-style cold-start speedup):
        // Avoids re-parsing hundreds of YAML files after panel restart when fingerprint matches.
        if let Some(restored) = self.load_l2_index(&dir_str, &fingerprint) {
            let entries = Arc::new(restored);
            if let Ok(mut guard) = self.cache.write() {
                *guard = Some(ManifestCache {
                    dir: catalog_dir,
                    fingerprint,
                    checked_at: now,
                    entries: Arc::clone(&entries),
                });
            }
            return Ok(entries);
        }

        // Cold/invalidated path: parse manifests once, warm L1 RAM cache and persist L2 SQLite index.
        let mut parsed = Vec::new();
        for entry in fs::read_dir(&catalog_dir)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let manifest_path = path.join("data.yml");
            if !manifest_path.exists() {
                continue;
            }
            match CachedManifest::read(&path, false) {
                Ok(manifest) => parsed.push(manifest),
                Err(err) => tracing::warn!("skip manifest {}: {err:#}", path.display()),
            }
        }

        self.save_l2_index(&dir_str, &fingerprint, &parsed);
        let entries = Arc::new(parsed);
        if let Ok(mut guard) = self.cache.write() {
            *guard = Some(ManifestCache {
                dir: catalog_dir,
                fingerprint,
                checked_at: now,
                entries: Arc::clone(&entries),
            });
        }
        Ok(entries)
    }
}
