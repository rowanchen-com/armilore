//! Store synchronization scheduling and task execution.
mod checkout;
mod git;
mod settings;

pub(crate) use checkout::validate_checkout;
use git::{detect_git_commit, detect_git_remote};
pub(crate) use git::{validate_branch, validate_repo_url};
pub(crate) use settings::{StoreChanges, queue_sync};

use crate::{db::Database, state::AppState};
use anyhow::{Result, ensure};
use rusqlite::params;

pub const DEFAULT_REPO_URL: &str = "https://github.com/armilore/appstore.git";
pub const DEFAULT_BRANCH: &str = "main";
pub const AUTO_SYNC_MAX_FAILURES: u32 = 3;

pub(crate) fn has_local_catalog(path: &std::path::Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_dir())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SyncKind {
    Scheduled,
    Remote,
    Local,
    Offline,
}

impl SyncKind {
    pub(crate) fn mode(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Offline => "offline",
            Self::Scheduled | Self::Remote => "remote",
        }
    }

    pub(crate) fn action(self) -> &'static str {
        match self {
            Self::Local => "catalog.refresh",
            Self::Offline => "catalog.import",
            Self::Scheduled | Self::Remote => "sync",
        }
    }
}

pub(crate) struct SyncJob {
    pub archive: Option<axum::body::Bytes>,
    pub task_id: i64,
    pub kind: SyncKind,
    pub repo_url: String,
    pub branch: String,
    pub actor: String,
    pub ip: String,
}

/// Computes the next scheduled automatic sync timestamp (UTC seconds), applying
/// exponential backoff after transient failures and pausing cleanly once the
/// circuit breaker (`AUTO_SYNC_MAX_FAILURES`) trips.
pub fn compute_next_auto_sync(now: i64, interval_hours: u32, consecutive_failures: u32) -> i64 {
    if interval_hours == 0 || consecutive_failures >= AUTO_SYNC_MAX_FAILURES {
        return 0;
    }
    let base_secs = i64::from(interval_hours) * 3600;
    if consecutive_failures == 0 {
        return now + base_secs;
    }
    let shift = consecutive_failures.saturating_sub(1).min(4);
    let backoff = (base_secs.saturating_mul(1i64 << shift)).min(24 * 3600);
    now + backoff
}

pub fn maybe_trigger_auto_sync(state: &AppState) {
    let job = match queue_sync(&state.db, SyncKind::Scheduled, "scheduler", "127.0.0.1") {
        Ok(Some(job)) => job,
        Ok(None) => return,
        Err(err) => {
            tracing::warn!("cannot schedule store sync: {err}");
            return;
        }
    };
    spawn(state.clone(), job);
}

fn append_log(db: &Database, task_id: i64, line: &str) {
    let _ = db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET output = output || ?1 WHERE id = ?2",
            params![format!("{line}\n"), task_id],
        )?;
        Ok(())
    });
}

pub(crate) fn spawn(state: AppState, mut job: SyncJob) {
    tokio::spawn(async move {
        let result = execute_sync(&state, &mut job).await;
        let status = if result.is_ok() { "success" } else { "failed" };
        if let Err(err) = settings::finish(&state.db, &job, &result) {
            tracing::error!(
                "unable to save store sync result for task {}: {err:#}",
                job.task_id
            );
        }
        state.db.log_operation(
            "appstore",
            job.kind.action(),
            job.kind.mode(),
            &job.actor,
            &job.ip,
            status,
        );
    });
}

async fn execute_sync(state: &AppState, job: &mut SyncJob) -> Result<(String, String)> {
    let catalog_dir = state.catalog.catalog_dir();
    append_log(
        &state.db,
        job.task_id,
        &format!("[armilore] 当前应用商店目录: {}", catalog_dir.display()),
    );

    let local = job.kind == SyncKind::Local;
    let note = if job.kind == SyncKind::Offline {
        let data = job
            .archive
            .take()
            .ok_or_else(|| anyhow::anyhow!("missing store archive"))?;
        checkout::offline(state, job.task_id, data).await?
    } else if local {
        append_log(
            &state.db,
            job.task_id,
            "[armilore] 正在重新扫描本地应用商店目录...",
        );
        String::new()
    } else {
        checkout::remote(state, job, catalog_dir).await?
    };

    let catalog = state.catalog.clone();
    let mut checkout = super::checkout_lock().write().await;
    let (total, commit) = tokio::task::spawn_blocking(move || -> Result<_> {
        // A local edit may replace scripts without changing Git HEAD. Advance
        // the checkout generation so queued work observes the new catalog.
        if local {
            *checkout = checkout.wrapping_add(1);
        }
        let _guard = checkout;
        catalog.invalidate_cache();
        let verified = validate_checkout(catalog.catalog_dir())?;
        let packages = catalog.list_packages()?;
        ensure!(
            packages.len() == verified,
            "catalog changed while refreshing"
        );
        let commit = detect_git_commit(catalog.catalog_dir()).unwrap_or_default();
        Ok((packages.len(), commit))
    })
    .await??;

    append_log(
        &state.db,
        job.task_id,
        &format!("[armilore] 清单校验完成：共 {total} 个容器应用"),
    );

    let msg = if local {
        format!("本地目录已刷新 · 共 {total} 个应用")
    } else if !note.is_empty() {
        format!("已同步 · {note} · 共 {total} 个应用")
    } else if !commit.is_empty() {
        format!("已同步至 {commit} · 共 {total} 个应用")
    } else {
        format!("目录已刷新 · 共 {total} 个应用")
    };

    Ok((commit, msg))
}

#[cfg(test)]
mod tests {
    use super::{
        AUTO_SYNC_MAX_FAILURES, compute_next_auto_sync, validate_branch, validate_repo_url,
    };

    #[test]
    fn validates_repo_urls() {
        assert!(validate_repo_url("https://github.com/armilore/appstore.git").is_ok());
        assert!(validate_repo_url("git@github.com:armilore/appstore.git").is_ok());
        assert!(validate_repo_url("").is_ok());
        assert!(validate_repo_url("--upload-pack=sh").is_err());
        assert!(validate_repo_url("file:///etc/passwd").is_err());
        assert!(validate_repo_url("https://example.com/a b").is_err());
    }

    #[test]
    fn validates_branches() {
        assert_eq!(validate_branch("main").unwrap(), "main");
        assert_eq!(validate_branch("release/v1.0").unwrap(), "release/v1.0");
        assert_eq!(validate_branch("").unwrap(), "main");
        assert!(validate_branch("--exec").is_err());
        assert!(validate_branch("../evil").is_err());
    }

    #[test]
    fn auto_sync_backoff_and_circuit_breaker() {
        let now = 1_700_000_000;
        // Manual only -> never scheduled.
        assert_eq!(compute_next_auto_sync(now, 0, 0), 0);
        // Normal 6h schedule.
        assert_eq!(compute_next_auto_sync(now, 6, 0), now + 6 * 3600);
        // 1st failure -> 6h backoff; 2nd failure -> 12h backoff.
        assert_eq!(compute_next_auto_sync(now, 6, 1), now + 6 * 3600);
        assert_eq!(compute_next_auto_sync(now, 6, 2), now + 12 * 3600);
        // 3rd failure trips circuit breaker -> pauses background retries (0).
        assert_eq!(compute_next_auto_sync(now, 6, AUTO_SYNC_MAX_FAILURES), 0);
    }
}
