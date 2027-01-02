//! Unified operation pipeline: per-resource async locking, atomic file backup/rollback,
//! and guaranteed audit logging across apps, mounted configs, websites, firewall, and MCP.

use crate::db::Database;
use anyhow::Result;
mod atomic;
pub(crate) mod aws;
pub(crate) mod git;
pub(crate) mod ip;
pub(crate) mod mounts;
mod process;
pub(crate) mod reader;
mod space;
pub(crate) mod stream;
pub(crate) mod uri;
pub(crate) use atomic::exchange_paths;
pub use atomic::{FileBackup, write_atomic};
pub(crate) use atomic::{file_revision, metadata_unchanged, rename_exclusive};
pub(crate) use process::{bounded_output, capture_output};
pub(crate) use space::{ArchiveSpace, archive_space, free_bytes};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

static RESOURCE_LOCKS: OnceLock<StdMutex<HashMap<String, Arc<AsyncMutex<()>>>>> = OnceLock::new();

/// Acquires an exclusive async lock for a logical resource key (e.g. `"app:nginx"`,
/// `"website"`, `"firewall"`, `"app:example"`). Concurrent operations on distinct keys
/// proceed in parallel while mutations on the same resource serialize cleanly.
pub async fn lock_resource(key: &str) -> OwnedMutexGuard<()> {
    resource_mutex(key).lock_owned().await
}

/// Skip a busy resource on this polling cycle. Do not queue behind mutations.
pub(crate) fn try_lock_resource(key: &str) -> Option<OwnedMutexGuard<()>> {
    resource_mutex(key).try_lock_owned().ok()
}

/// Read-only snapshot for name suggestions. This neither acquires locks nor
/// allocates a mutex for each candidate. Writers still acquire their own lock.
pub(crate) fn busy_resources(prefix: &str) -> std::collections::HashSet<String> {
    let Some(map) = RESOURCE_LOCKS.get() else {
        return Default::default();
    };
    map.lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(_, lock)| Arc::strong_count(lock) > 1)
        .filter_map(|(name, _)| name.strip_prefix(prefix).map(str::to_owned))
        .collect()
}

fn resource_mutex(key: &str) -> Arc<AsyncMutex<()>> {
    let map = RESOURCE_LOCKS.get_or_init(|| StdMutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    // Only the registry owns idle locks. Holders and pending waiters own an Arc too.
    if !guard.contains_key(key) {
        guard.retain(|_, lock| Arc::strong_count(lock) > 1);
    }
    Arc::clone(
        guard
            .entry(key.to_string())
            .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
    )
}

pub struct Audit<'a> {
    pub scope: &'a str,
    pub action: &'a str,
    pub target: &'a str,
    pub actor: &'a str,
    pub ip: &'a str,
}

/// Runs a privileged mutation under a per-resource lock and guarantees an audit record
/// in `operation_logs` regardless of success or failure.
pub async fn run_audited<T, F, Fut>(
    db: &Database,
    resource_lock_key: &str,
    audit: Audit<'_>,
    work: F,
) -> Result<T>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    let _guard = lock_resource(resource_lock_key).await;
    let res = work().await;
    db.log_operation(
        audit.scope,
        audit.action,
        audit.target,
        audit.actor,
        audit.ip,
        if res.is_ok() { "success" } else { "failed" },
    );
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::{
        fs,
        path::{Path, PathBuf},
    };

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

        let mut backup =
            FileBackup::capture_optional(&[existing.as_path(), added.as_path()]).unwrap();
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
