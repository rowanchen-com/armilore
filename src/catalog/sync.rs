//! App Store catalog synchronization engine (1Panel-style remote GitHub/Git sync + local rescan).
//! Runs asynchronously as a tracked task so real-time progress streams into `TaskLogDrawer`.

use crate::catalog::runner;
use crate::db::Database;
use crate::state::AppState;
use anyhow::{Result, bail, ensure};
use jiff::Timestamp;
use rusqlite::params;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

pub const DEFAULT_REPO_URL: &str = "https://github.com/rowanchen-com/armilore-appstore.git";
pub const DEFAULT_BRANCH: &str = "main";
pub const AUTO_SYNC_MAX_FAILURES: u32 = 3;
const GIT_TIMEOUT: Duration = Duration::from_secs(45);

pub struct SyncJob {
    pub task_id: i64,
    pub mode: String,    // "remote" | "local"
    pub trigger: String, // "manual" | "auto"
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

/// Accept a checkout only if every package can be decoded using the runtime parser.
fn validate_checkout(dir: &Path) -> Result<usize> {
    let mut count = 0;
    for item in std::fs::read_dir(dir)? {
        let entry = item?;
        if !entry.file_type()?.is_dir() || !entry.path().join("data.yml").is_file() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        ensure!(
            super::valid_app_id(&id),
            "invalid application directory {id}"
        );
        let manifest = super::CatalogService::checked_manifest(&id, &entry.path())?;
        ensure!(
            !manifest.raw.name.trim().is_empty() && !manifest.raw.actions.is_empty(),
            "incomplete manifest: {id}"
        );
        count += 1;
    }
    ensure!(count > 0, "store has no packages");
    Ok(count)
}

struct SyncStage(PathBuf);
impl Drop for SyncStage {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Called every minute by the background scheduler (`jobs.rs`). Respects the
/// user-configured cadence, exponential backoff, and 3-failure circuit breaker so
/// offline or air-gapped hosts never spam failed sync tasks.
pub fn maybe_trigger_auto_sync(state: &AppState) {
    if !state.full_host_access {
        return;
    }
    let Ok(mut settings) = state.catalog.load_store_settings() else {
        return;
    };
    if settings.auto_sync_interval_hours == 0 {
        return;
    }
    if settings.consecutive_failures >= AUTO_SYNC_MAX_FAILURES {
        return;
    }
    if settings.last_sync_status == "syncing" {
        let running=state.db.with_conn(|c|Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE package='appstore' AND action='sync' AND status='running')",[],|r|r.get::<_,bool>(0))?));
        if !matches!(running, Ok(false)) {
            return;
        }
        settings.last_sync_status = "interrupted".into();
        settings.last_sync_message = "Previous synchronization was interrupted".into();
        if let Err(e) = state.catalog.save_store_settings(&settings) {
            tracing::warn!("sync state: {e}");
            return;
        }
    }
    let now = Timestamp::now().as_second();
    if settings.next_auto_sync_at <= 0 {
        settings.next_auto_sync_at = compute_next_auto_sync(
            now,
            settings.auto_sync_interval_hours,
            settings.consecutive_failures,
        );
        let _ = state.catalog.save_store_settings(&settings);
        return;
    }
    if now < settings.next_auto_sync_at {
        return;
    }
    let Ok(Some(task_id)) = queue_sync(&state.db) else {
        return;
    };
    spawn(
        state.clone(),
        SyncJob {
            task_id,
            mode: "remote".to_string(),
            trigger: "auto".to_string(),
            repo_url: settings.sync_repo_url,
            branch: settings.sync_branch,
            actor: "scheduler".to_string(),
            ip: "127.0.0.1".to_string(),
        },
    );
}

pub fn validate_repo_url(raw: &str) -> Result<String> {
    let url = raw.trim();
    if url.is_empty() {
        return Ok(String::new());
    }
    ensure!(
        url.len() <= 512 && !url.starts_with('-') && !url.chars().any(char::is_whitespace),
        "invalid repository URL"
    );
    ensure!(
        url.starts_with("https://") || url.starts_with("http://") || url.starts_with("git@"),
        "repository URL must start with https://, http://, or git@"
    );
    if let Some((_, remote)) = url.split_once("://") {
        let host = remote.split('/').next().unwrap_or_default();
        ensure!(
            !host.is_empty() && !host.contains('@') && !url.contains(['?', '#']),
            "use a repository URL without embedded credentials, query or fragment"
        );
    }
    Ok(url.to_owned())
}

pub fn validate_branch(raw: &str) -> Result<String> {
    let branch = raw.trim();
    if branch.is_empty() {
        return Ok(DEFAULT_BRANCH.to_string());
    }
    ensure!(
        branch.len() <= 128
            && !branch.starts_with('-')
            && !branch.contains("..")
            && branch
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/')),
        "invalid git branch name"
    );
    Ok(branch.to_string())
}

/// Finds the git repository root corresponding to `catalog_dir` (either `<repo>/apps` or `<repo>`).
pub fn find_git_repo_root(catalog_dir: &Path) -> Option<PathBuf> {
    if catalog_dir.join(".git").exists() {
        return Some(catalog_dir.to_path_buf());
    }
    if let Some(parent) = catalog_dir.parent()
        && catalog_dir.file_name().is_some_and(|s| s == "apps")
        && parent.join(".git").exists()
    {
        return Some(parent.to_path_buf());
    }
    None
}

/// Best-effort synchronous read of the current git remote origin URL.
pub fn detect_git_remote(catalog_dir: &Path) -> Option<String> {
    let repo = find_git_repo_root(catalog_dir)?;
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(&repo)
        .args(["remote", "get-url", "origin"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    validate_repo_url(&url).ok().filter(|s| !s.is_empty())
}

/// Best-effort synchronous read of the current git short HEAD commit hash.
pub fn detect_git_commit(catalog_dir: &Path) -> Option<String> {
    let repo = find_git_repo_root(catalog_dir)?;
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(&repo)
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let commit = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if commit.is_empty() {
        None
    } else {
        Some(commit)
    }
}

pub fn queue_sync(db: &Database) -> Result<Option<i64>> {
    runner::queue(db, "appstore", "sync", "armilore-appstore")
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

fn finish_task(db: &Database, task_id: i64, status: &str) {
    let done = Timestamp::now().as_second();
    let _ = db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET status = ?1, finished_at = ?2 WHERE id = ?3",
            params![status, done, task_id],
        )?;
        Ok(())
    });
}

async fn run_git(repo: Option<&Path>, args: &[&str]) -> Result<(bool, String)> {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(dir) = repo {
        cmd.arg("-C").arg(dir);
    }
    cmd.args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let out = tokio::time::timeout(GIT_TIMEOUT, cmd.output())
        .await
        .map_err(|_| anyhow::anyhow!("git command timed out after {}s", GIT_TIMEOUT.as_secs()))?
        .map_err(|err| anyhow::anyhow!("failed to execute git: {err}"))?;

    let mut combined = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !stderr.is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }
    Ok((out.status.success(), combined))
}

pub fn spawn(state: AppState, job: SyncJob) {
    tokio::spawn(async move {
        let now = Timestamp::now().as_second();
        if let Ok(mut settings) = state.catalog.load_store_settings() {
            settings.last_sync_status = "syncing".to_string();
            let _ = state.catalog.save_store_settings(&settings);
        }

        let res = execute_sync(&state, &job).await;
        let finished_at = Timestamp::now().as_second();

        match res {
            Ok((commit, message)) => {
                let ts = finished_at.max(now);
                if let Ok(mut settings) = state.catalog.load_store_settings() {
                    settings.last_sync_at = ts;
                    settings.last_sync_success_at = ts;
                    settings.last_sync_status = "success".to_string();
                    settings.last_sync_commit = commit;
                    settings.last_sync_message = message.clone();
                    settings.last_sync_trigger = job.trigger.clone();
                    settings.consecutive_failures = 0;
                    settings.next_auto_sync_at =
                        compute_next_auto_sync(ts, settings.auto_sync_interval_hours, 0);
                    let _ = state.catalog.save_store_settings(&settings);
                }
                append_log(&state.db, job.task_id, &format!("[armilore] ✓ {message}"));
                finish_task(&state.db, job.task_id, "success");
                state.db.log_operation(
                    "appstore", "sync", &job.mode, &job.actor, &job.ip, "success",
                );
            }
            Err(err) => {
                let err_msg = err.to_string();
                let ts = finished_at.max(now);
                if let Ok(mut settings) = state.catalog.load_store_settings() {
                    settings.last_sync_at = ts;
                    settings.last_sync_trigger = job.trigger.clone();
                    settings.consecutive_failures = settings.consecutive_failures.saturating_add(1);
                    let tripped = settings.consecutive_failures >= AUTO_SYNC_MAX_FAILURES;
                    settings.next_auto_sync_at = compute_next_auto_sync(
                        ts,
                        settings.auto_sync_interval_hours,
                        settings.consecutive_failures,
                    );
                    if job.trigger == "auto" {
                        // Degrade gracefully instead of screaming red errors on offline/restricted hosts.
                        settings.last_sync_status = "degraded".to_string();
                        settings.last_sync_message = if tripped {
                            format!(
                                "后台自动同步连续 {} 次不可达，已自动暂停，本地商店可正常使用（{}）",
                                settings.consecutive_failures, err_msg
                            )
                        } else {
                            format!("后台自动同步暂不可达，已退避重试（{err_msg}）")
                        };
                    } else {
                        settings.last_sync_status = "failed".to_string();
                        settings.last_sync_message = err_msg.clone();
                    }
                    let _ = state.catalog.save_store_settings(&settings);
                }
                append_log(
                    &state.db,
                    job.task_id,
                    &format!("[armilore] ✗ 同步失败: {err_msg}"),
                );
                finish_task(&state.db, job.task_id, "failed");
                state
                    .db
                    .log_operation("appstore", "sync", &job.mode, &job.actor, &job.ip, "failed");
            }
        }
    });
}

async fn execute_sync(state: &AppState, job: &SyncJob) -> Result<(String, String)> {
    let catalog_dir = state.catalog.catalog_dir();
    if state.full_host_access {
        let catalog = state.catalog.clone();
        tokio::task::spawn_blocking(move || catalog.retain_existing()).await??;
    }
    append_log(
        &state.db,
        job.task_id,
        &format!(
            "[armilore] 当前应用商店目录: {}",
            catalog_dir.to_string_lossy().replace('\\', "/")
        ),
    );

    let mut note = String::new();

    if job.mode == "remote" {
        let repo_url = if job.repo_url.trim().is_empty() {
            DEFAULT_REPO_URL.to_string()
        } else {
            validate_repo_url(&job.repo_url)?
        };
        let branch = validate_branch(&job.branch)?;

        append_log(
            &state.db,
            job.task_id,
            &format!("[armilore] 正在连接远程仓库: {repo_url} (分支: {branch})"),
        );

        if let Some(repo_root) = find_git_repo_root(&catalog_dir) {
            // 1Panel-style zero-bandwidth fast pre-check via `git ls-remote` before fetching blobs.
            let refspec = format!("refs/heads/{branch}");
            let (ls_ok, ls_out) = run_git(None, &["ls-remote", &repo_url, &refspec]).await?;
            let remote_full_sha = if ls_ok {
                ls_out
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().next())
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            } else {
                String::new()
            };
            let (_, local_full_sha) = run_git(Some(&repo_root), &["rev-parse", "HEAD"]).await?;
            let local_full_sha = local_full_sha.trim().to_string();

            if !remote_full_sha.is_empty() && remote_full_sha == local_full_sha {
                let short_sha = &remote_full_sha[..remote_full_sha.len().min(7)];
                append_log(
                    &state.db,
                    job.task_id,
                    &format!(
                        "[armilore] 轻量探测 (ls-remote) 确认远程与本地提交一致 ({short_sha})，跳过拉取并刷新缓存。"
                    ),
                );
                note = format!("已是最新 {short_sha}");
            } else {
                let (ok, out) = run_git(
                    Some(&repo_root),
                    &["fetch", "--no-tags", &repo_url, &branch],
                )
                .await?;
                if !out.is_empty() {
                    append_log(&state.db, job.task_id, &out);
                }
                if !ok {
                    bail!("git fetch 失败（请检查网络连通性或仓库地址）");
                }

                let (local_ok, local_hash) = run_git(
                    Some(&repo_root),
                    &["rev-parse", "--verify", "HEAD^{commit}"],
                )
                .await?;
                let (remote_ok, remote_hash) = run_git(
                    Some(&repo_root),
                    &["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
                )
                .await?;
                let local_hash = local_hash.trim();
                let remote_hash = remote_hash.trim();
                ensure!(
                    local_ok
                        && remote_ok
                        && matches!(remote_hash.len(), 40 | 64)
                        && remote_hash.bytes().all(|c| c.is_ascii_hexdigit()),
                    "cannot determine exact store revision"
                );
                append_log(
                    &state.db,
                    job.task_id,
                    &format!("[armilore] 已获取远程最新提交: {remote_hash}"),
                );

                if !local_hash.is_empty() && local_hash == remote_hash {
                    append_log(
                        &state.db,
                        job.task_id,
                        "[armilore] 远程商店与本地提交一致，跳过合并并刷新内存索引。",
                    );
                    note = format!("已是最新 {remote_hash}");
                } else {
                    let (checked, porcelain) =
                        run_git(Some(&repo_root), &["status", "--porcelain"]).await?;
                    ensure!(checked, "unable to inspect local working tree");
                    if porcelain.trim().is_empty() {
                        // Validate an isolated checkout of the fetched object before changing live files.
                        let candidate = SyncStage(
                            state
                                .layout
                                .tmp_dir()
                                .join(format!("candidate-{}", uuid::Uuid::new_v4())),
                        );
                        let candidate_path = candidate
                            .0
                            .to_str()
                            .ok_or_else(|| anyhow::anyhow!("invalid staging path"))?;
                        let (ok, _) = run_git(
                            Some(&repo_root),
                            &["worktree", "add", "--detach", candidate_path, remote_hash],
                        )
                        .await?;
                        ensure!(ok, "could not stage incoming store revision");
                        let staged_apps = if candidate.0.join("apps").is_dir() {
                            candidate.0.join("apps")
                        } else {
                            candidate.0.clone()
                        };
                        let validation = validate_checkout(&staged_apps);
                        let (removed, _) = run_git(
                            Some(&repo_root),
                            &["worktree", "remove", "--force", candidate_path],
                        )
                        .await?;
                        ensure!(removed, "could not release store staging worktree");
                        validation?;
                        let _guard = super::checkout_lock().write().await;
                        let (stable, head) = run_git(
                            Some(&repo_root),
                            &["rev-parse", "--verify", "HEAD^{commit}"],
                        )
                        .await?;
                        let (ok, dirty) =
                            run_git(Some(&repo_root), &["status", "--porcelain"]).await?;
                        ensure!(
                            stable && ok && head.trim() == local_hash && dirty.is_empty(),
                            "local store changed during validation; keeping local files"
                        );
                        let (merged, merge_out) =
                            run_git(Some(&repo_root), &["merge", "--ff-only", remote_hash]).await?;
                        if !merge_out.is_empty() {
                            append_log(&state.db, job.task_id, &merge_out);
                        }
                        ensure!(merged, "无法快进至已校验的商店版本，保留了本地提交");
                        state.catalog.invalidate_cache();
                    } else {
                        bail!("应用商店仓库有未提交修改，已保留本地内容，本次未同步");
                    }
                }
            }
        } else {
            // Fresh server without a .git repository: clone shallow copy into <root>/panel/appstore,
            // staging under <root>/panel/tmp/appstore-sync-tmp so the data root never collects stray dirs.
            let target_repo = state.layout.appstore_dir().to_path_buf();
            let tmp_root = state.layout.tmp_dir();
            let _ = std::fs::create_dir_all(tmp_root);
            if let Some(parent) = target_repo.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let stage = SyncStage(tmp_root.join(format!("appstore-sync-{}", uuid::Uuid::new_v4())));
            let staging = stage.0.clone();
            let staging_str = staging.to_string_lossy().to_string();
            let (ok, out) = run_git(
                None,
                &[
                    "clone",
                    "--depth",
                    "1",
                    "--branch",
                    &branch,
                    &repo_url,
                    &staging_str,
                ],
            )
            .await?;
            if !out.is_empty() {
                append_log(&state.db, job.task_id, &out);
            }
            if !ok {
                let _ = std::fs::remove_dir_all(&staging);
                bail!("git clone 失败（请确认已安装 git 且网络可访问远程仓库）");
            }
            let staged_apps_dir = if staging.join("apps").is_dir() {
                staging.join("apps")
            } else {
                staging.clone()
            };
            validate_checkout(&staged_apps_dir)?;
            let _guard = super::checkout_lock().write().await;
            let next_apps = if staging.join("apps").is_dir() {
                target_repo.join("apps")
            } else {
                target_repo.clone()
            };
            let old =
                target_repo.with_file_name(format!("appstore-previous-{}", uuid::Uuid::new_v4()));
            let had_previous = target_repo.try_exists()?;
            if had_previous {
                ensure!(
                    target_repo.symlink_metadata()?.is_dir(),
                    "expected a local directory"
                );
                std::fs::rename(&target_repo, &old)?;
            }
            if let Err(err) = std::fs::rename(&staging, &target_repo) {
                if had_previous {
                    std::fs::rename(&old, &target_repo)?;
                }
                return Err(err.into());
            }
            if let Err(err) = state.db.set_setting(
                "catalog_synced_dir",
                &next_apps.to_string_lossy().replace('\\', "/"),
            ) {
                std::fs::rename(&target_repo, &staging)?;
                if had_previous {
                    std::fs::rename(&old, &target_repo)?;
                }
                return Err(err);
            }
            state.catalog.set_catalog_dir(next_apps.clone());
            if had_previous {
                append_log(
                    &state.db,
                    job.task_id,
                    &format!("Previous store retained at {}", old.display()),
                );
            }
            append_log(
                &state.db,
                job.task_id,
                &format!(
                    "[armilore] 已切换应用商店目录至: {}",
                    next_apps.to_string_lossy().replace('\\', "/")
                ),
            );
        }
    } else {
        append_log(
            &state.db,
            job.task_id,
            "[armilore] 正在重新扫描本地应用商店目录...",
        );
    }

    state.catalog.invalidate_cache();
    let packages = state.catalog.list_packages()?;
    let total = packages.len();
    ensure!(total > 0, "未找到可用的应用清单，未将本次刷新标为成功");
    let container_count = packages
        .iter()
        .filter(|p| p.kind == "container" || p.deployment == "container")
        .count();
    let native_count = total.saturating_sub(container_count);

    append_log(
        &state.db,
        job.task_id,
        &format!(
            "[armilore] 清单校验完成：共扫描到 {total} 个有效应用（原生与运行环境 {native_count} 个，容器应用 {container_count} 个）"
        ),
    );

    let commit = detect_git_commit(&state.catalog.catalog_dir()).unwrap_or_default();
    let msg = if !note.is_empty() {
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
        assert!(
            validate_repo_url("https://github.com/rowanchen-com/armilore-appstore.git").is_ok()
        );
        assert!(validate_repo_url("git@github.com:rowanchen-com/armilore-appstore.git").is_ok());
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
