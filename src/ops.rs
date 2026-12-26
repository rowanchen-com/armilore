//! Unified operation pipeline: per-resource async locking, atomic file backup/rollback,
//! and guaranteed audit logging across apps, native configs, websites, firewall, and MCP.

use crate::db::Database;
use anyhow::{Result, bail, ensure};
use std::collections::HashMap;
use std::fs;
use std::future::Future;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

static RESOURCE_LOCKS: OnceLock<StdMutex<HashMap<String, Arc<AsyncMutex<()>>>>> = OnceLock::new();

/// Acquires an exclusive async lock for a logical resource key (e.g. `"app:nginx"`,
/// `"website"`, `"firewall"`, `"native:redis"`). Concurrent operations on distinct keys
/// proceed in parallel while mutations on the same resource serialize cleanly.
pub async fn lock_resource(key: &str) -> OwnedMutexGuard<()> {
    let mutex = {
        let map = RESOURCE_LOCKS.get_or_init(|| StdMutex::new(HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            guard
                .entry(key.to_string())
                .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
        )
    };
    mutex.lock_owned().await
}

/// Atomically replaces an existing regular file (or creates a new regular file) via
/// same-directory temporary file + fsync + rename, preserving file permissions on Unix.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let existing_meta = match path.symlink_metadata() {
        Ok(m) => {
            ensure!(m.is_file(), "target is not a regular file");
            Some(m)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(err.into()),
    };

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }

    let tmp = path.with_file_name(format!(".armilore-{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let mut dest = options.open(&tmp)?;
    let written = (|| -> Result<()> {
        dest.write_all(bytes)?;
        if let Some(ref meta) = existing_meta {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                let _ = std::os::unix::fs::chown(&tmp, Some(meta.uid()), Some(meta.gid()));
            }
            dest.set_permissions(meta.permissions())?;
        }
        dest.sync_all()?;
        drop(dest);
        fs::rename(&tmp, path)?;
        Ok(())
    })();

    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Snapshot of one or more configuration files before mutation so any validation or
/// reload failure restores the previous bytes atomically.
pub struct FileBackup {
    entries: Vec<(PathBuf, Option<Vec<u8>>)>,
    applied: usize,
}

impl FileBackup {
    /// Captures the current contents of existing regular files. Rejects symlinks/directories.
    pub fn capture_existing(paths: &[&Path]) -> Result<Self> {
        let mut entries = Vec::with_capacity(paths.len());
        for &path in paths {
            ensure!(
                path.symlink_metadata()?.is_file(),
                "cannot edit symlinks or non-files: {}",
                path.display()
            );
            entries.push((path.to_path_buf(), Some(fs::read(path)?)));
        }
        Ok(Self {
            entries,
            applied: 0,
        })
    }

    /// Captures files that may or may not yet exist on disk.
    #[allow(dead_code)]
    pub fn capture_optional(paths: &[&Path]) -> Result<Self> {
        let mut entries = Vec::with_capacity(paths.len());
        for &path in paths {
            match path.symlink_metadata() {
                Ok(meta) => {
                    ensure!(meta.is_file(), "cannot edit symlinks or non-files");
                    entries.push((path.to_path_buf(), Some(fs::read(path)?)));
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    entries.push((path.to_path_buf(), None));
                }
                Err(err) => return Err(err.into()),
            }
        }
        Ok(Self {
            entries,
            applied: 0,
        })
    }

    /// Atomically applies new contents in lockstep with the captured paths.
    pub fn apply_writes(&mut self, writes: &[(&Path, &[u8])]) -> Result<()> {
        for &(path, bytes) in writes {
            write_atomic(path, bytes)?;
            self.applied += 1;
        }
        Ok(())
    }

    /// Restores every already-mutated file in reverse order.
    pub fn rollback(&self) -> Result<()> {
        let mut errors = Vec::new();
        for (path, original) in self.entries[..self.applied.min(self.entries.len())]
            .iter()
            .rev()
        {
            match original {
                Some(bytes) => {
                    if let Err(err) = write_atomic(path, bytes) {
                        errors.push(format!("{}: {err}", path.display()));
                    }
                }
                None => {
                    if let Err(err) = fs::remove_file(path)
                        && err.kind() != std::io::ErrorKind::NotFound
                    {
                        errors.push(format!("{}: {err}", path.display()));
                    }
                }
            }
        }
        if !errors.is_empty() {
            bail!("rollback failed: {}", errors.join(", "));
        }
        Ok(())
    }
}

/// Runs a privileged mutation under a per-resource lock and guarantees an audit record
/// in `operation_logs` regardless of success or failure.
#[allow(clippy::too_many_arguments)]
pub async fn run_audited<T, F, Fut>(
    db: &Database,
    resource_lock_key: &str,
    scope: &str,
    action: &str,
    target: &str,
    actor: &str,
    ip: &str,
    work: F,
) -> Result<T>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    let _guard = lock_resource(resource_lock_key).await;
    let res = work().await;
    db.log_operation(
        scope,
        action,
        target,
        actor,
        ip,
        if res.is_ok() { "success" } else { "failed" },
    );
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct TempTestDir(PathBuf);
    impl TempTestDir {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "armilore-test-{prefix}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn resource_locks_serialize_same_key_and_allow_parallel_distinct_keys() {
        let active = Arc::new(AtomicUsize::new(0));
        let max_seen = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for _ in 0..4 {
            let active = Arc::clone(&active);
            let max_seen = Arc::clone(&max_seen);
            handles.push(tokio::spawn(async move {
                let _g = lock_resource("test:same-key").await;
                let cur = active.fetch_add(1, Ordering::SeqCst) + 1;
                max_seen.fetch_max(cur, Ordering::SeqCst);
                tokio::time::sleep(std::time::Duration::from_millis(15)).await;
                active.fetch_sub(1, Ordering::SeqCst);
            }));
        }
        for h in handles {
            h.await.unwrap();
        }
        assert_eq!(max_seen.load(Ordering::SeqCst), 1);

        // Distinct keys must not block each other.
        let _g1 = lock_resource("test:distinct-a").await;
        let _g2 = lock_resource("test:distinct-b").await;
    }

    #[test]
    fn file_backup_rolls_back_modified_and_new_files() {
        let dir = TempTestDir::new("ops");
        let existing = dir.path().join("nginx.conf");
        let added = dir.path().join("extra.conf");
        fs::write(&existing, b"worker_processes 2;\n").unwrap();

        let mut backup = FileBackup::capture_optional(&[existing.as_path(), added.as_path()])
            .unwrap();
        backup
            .apply_writes(&[
                (existing.as_path(), b"worker_processes INVALID;\n"),
                (added.as_path(), b"extra;\n"),
            ])
            .unwrap();
        assert_eq!(
            fs::read_to_string(&existing).unwrap(),
            "worker_processes INVALID;\n"
        );
        assert!(added.exists());

        backup.rollback().unwrap();
        assert_eq!(
            fs::read_to_string(&existing).unwrap(),
            "worker_processes 2;\n"
        );
        assert!(!added.exists());
    }
}
