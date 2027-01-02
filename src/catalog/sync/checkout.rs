//! Validate incoming content in a staging directory before switching the live catalog.
use super::git::{detect_git_remote, find_git_repo_root, run_git, run_remote};
use super::{DEFAULT_REPO_URL, SyncJob, append_log, validate_branch, validate_repo_url};
use crate::{catalog, state::AppState};
use anyhow::{Result, ensure};
use std::path::{Path, PathBuf};

/// Accept a checkout only if every package can be decoded using the runtime parser.
pub(crate) fn validate_checkout(dir: &Path) -> Result<usize> {
    ensure!(
        dir.symlink_metadata()?.is_dir(),
        "expected a real apps directory"
    );
    let paths = catalog::manifest::package_dirs(dir)?;
    ensure!(!paths.is_empty(), "store has no packages");
    for path in &paths {
        let manifest = catalog::CachedManifest::read(path)?;
        let id = &manifest.raw.id;
        ensure!(
            !manifest.raw.name.trim().is_empty() && !manifest.raw.actions.is_empty(),
            "incomplete manifest: {id}"
        );
        if let Some(spec) = &manifest.raw.workbench
            && !spec.tuning.is_empty()
        {
            ensure!(
                catalog::manifest::read_tuning(dir, &spec.tuning)?.is_some(),
                "{id}: missing tuning form"
            );
        }
    }
    Ok(paths.len())
}

struct SyncStage(PathBuf);
impl Drop for SyncStage {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn validate_staged(dir: PathBuf) -> Result<usize> {
    tokio::task::spawn_blocking(move || validate_checkout(&dir)).await?
}

pub(super) async fn remote(state: &AppState, job: &SyncJob, catalog_dir: &Path) -> Result<String> {
    let repo_url = if job.repo_url.trim().is_empty() {
        let dir = catalog_dir.to_path_buf();
        tokio::task::spawn_blocking(move || detect_git_remote(&dir))
            .await?
            .unwrap_or_else(|| DEFAULT_REPO_URL.to_owned())
    } else {
        validate_repo_url(&job.repo_url)?
    };
    let branch = validate_branch(&job.branch)?;
    append_log(
        &state.db,
        job.task_id,
        &format!("[armilore] 正在连接远程仓库: {repo_url} (分支: {branch})"),
    );
    if let Some(repo) = find_git_repo_root(catalog_dir) {
        update(state, job.task_id, repo, &repo_url, &branch).await
    } else {
        clone_store(state, job.task_id, &repo_url, &branch).await?;
        Ok(String::new())
    }
}

async fn revision(repo: &Path, name: &str) -> Result<String> {
    let (ok, hash) = run_git(Some(repo), &["rev-parse", "--verify", name]).await?;
    let hash = hash.trim();
    ensure!(
        ok && matches!(hash.len(), 40 | 64) && hash.bytes().all(|c| c.is_ascii_hexdigit()),
        "cannot determine exact store revision"
    );
    Ok(hash.to_owned())
}

async fn require_clean(repo: &Path) -> Result<()> {
    let (ok, status) = run_git(
        Some(repo),
        &["status", "--porcelain", "--untracked-files=normal"],
    )
    .await?;
    ensure!(ok, "unable to inspect local working tree");
    ensure!(
        status.is_empty(),
        "应用商店仓库有未提交修改，已保留本地内容，本次未同步"
    );
    Ok(())
}

async fn validate_commit(state: &AppState, repo: &Path, commit: &str) -> Result<()> {
    let candidate = SyncStage(
        state
            .layout
            .tmp_dir()
            .join(format!("candidate-{}", uuid::Uuid::new_v4())),
    );
    let path = candidate
        .0
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("invalid staging path"))?;
    let (ok, _) = run_git(Some(repo), &["worktree", "add", "--detach", path, commit]).await?;
    ensure!(ok, "could not stage incoming store revision");
    // Validate exactly the directory used after the merge, not another
    // package tree that happens to exist in the same repository.
    let validation = validate_staged(candidate.0.join("apps")).await;
    let (removed, _) = run_git(Some(repo), &["worktree", "remove", "--force", path]).await?;
    ensure!(removed, "could not release store staging worktree");
    validation?;
    Ok(())
}

async fn update(
    state: &AppState,
    task_id: i64,
    repo: &Path,
    url: &str,
    branch: &str,
) -> Result<String> {
    let local = revision(repo, "HEAD^{commit}").await?;
    let refspec = format!("refs/heads/{branch}");
    let (ok, out) = run_remote(state, None, &["ls-remote", url, &refspec]).await?;
    require_clean(repo).await?;
    ensure!(
        revision(repo, "HEAD^{commit}").await? == local,
        "local store changed during synchronization"
    );
    if ok && out.split_whitespace().next() == Some(local.as_str()) {
        let short = &local[..7];
        append_log(
            &state.db,
            task_id,
            &format!("[armilore] 远程与本地提交一致 ({short})，跳过拉取并刷新缓存。"),
        );
        return Ok(format!("已是最新 {short}"));
    }
    let (ok, out) = run_remote(state, Some(repo), &["fetch", "--no-tags", url, &refspec]).await?;
    if !out.is_empty() {
        append_log(&state.db, task_id, &out);
    }
    ensure!(ok, "git fetch 失败（请检查网络连通性或仓库地址）");
    let remote = revision(repo, "FETCH_HEAD^{commit}").await?;
    if local == remote {
        require_clean(repo).await?;
        ensure!(
            revision(repo, "HEAD^{commit}").await? == local,
            "local store changed during synchronization"
        );
        return Ok(format!("已是最新 {}", &remote[..7]));
    }
    // Git's --ff-only also exits successfully when a remote is older than
    // HEAD. Do not report a rollback as an applied upgrade.
    let (forward, _) = run_git(
        Some(repo),
        &["merge-base", "--is-ancestor", &local, &remote],
    )
    .await?;
    ensure!(forward, "无法快进至远程商店版本，保留了本地提交");
    validate_commit(state, repo, &remote).await?;

    let mut generation = catalog::checkout_lock().write().await;
    ensure!(
        revision(repo, "HEAD^{commit}").await? == local,
        "local store changed during validation; keeping local files"
    );
    require_clean(repo).await?;
    let result = run_git(Some(repo), &["merge", "--ff-only", &remote]).await;
    // A failed merge can also touch live files.
    *generation = generation.wrapping_add(1);
    state.catalog.invalidate_cache();
    let (merged, out) = result?;
    if !out.is_empty() {
        append_log(&state.db, task_id, &out);
    }
    ensure!(
        merged && revision(repo, "HEAD^{commit}").await? == remote,
        "商店没有切换到已校验的提交，本次同步未完成"
    );
    Ok(String::new())
}

async fn clone_store(state: &AppState, task_id: i64, repo_url: &str, branch: &str) -> Result<()> {
    let target_repo = state.layout.appstore_dir().to_path_buf();
    let tmp_root = state.layout.tmp_dir();
    std::fs::create_dir_all(tmp_root)?;
    if let Some(parent) = target_repo.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let stage = SyncStage(tmp_root.join(format!("appstore-sync-{}", uuid::Uuid::new_v4())));
    let staging = stage.0.clone();
    let staging_str = staging.to_string_lossy().to_string();
    let (ok, out) = run_remote(
        state,
        None,
        &[
            "clone",
            "--depth",
            "1",
            "--branch",
            branch,
            repo_url,
            &staging_str,
        ],
    )
    .await?;
    if !out.is_empty() {
        append_log(&state.db, task_id, &out);
    }
    ensure!(
        ok,
        "git clone 失败（请确认已安装 git 且网络可访问远程仓库）"
    );
    validate_staged(staging.join("apps")).await?;
    activate(state, task_id, &stage).await
}

pub(super) async fn offline(
    state: &AppState,
    task_id: i64,
    data: axum::body::Bytes,
) -> Result<String> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let stage = SyncStage(
        state
            .layout
            .tmp_dir()
            .join(format!("catalog-import-{}", uuid::Uuid::new_v4())),
    );
    let (stage, digest) = tokio::task::spawn_blocking(move || -> Result<_> {
        std::fs::DirBuilder::new().mode(0o700).create(&stage.0)?;
        let digest = crate::auth::sha256_hex(&data);
        let mut count = 0;
        // A store contains executable lifecycle hooks. Extract only the
        // package.sh layout in a new private directory, never in the live tree.
        crate::backups::app_import::visit_gzip(
            &data,
            128 * 1024 * 1024,
            |name, dir, size, content| {
                count += 1;
                ensure!(
                    count <= 8192 && size <= 8 * 1024 * 1024,
                    "store archive too large"
                );
                ensure!(
                    ((name == "apps" && dir)
                        || name.starts_with("apps/")
                        || (name == "LICENSE" && !dir))
                        && !name
                            .split('/')
                            .any(|part| part.eq_ignore_ascii_case(".git")),
                    "unexpected store archive path"
                );
                let path = stage.0.join(name);
                if dir {
                    std::fs::create_dir_all(path)?;
                } else {
                    std::fs::create_dir_all(path.parent().expect("store member has parent"))?;
                    let mut file = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .custom_flags(libc::O_NOFOLLOW)
                        .mode(if name.ends_with(".sh") { 0o700 } else { 0o600 })
                        .open(path)?;
                    ensure!(
                        std::io::copy(content, &mut file)? == size,
                        "truncated store member"
                    );
                }
                Ok(())
            },
        )?;
        validate_checkout(&stage.0.join("apps"))?;
        Ok((stage, digest))
    })
    .await??;
    activate(state, task_id, &stage).await?;
    Ok(format!("store.tar.gz SHA-256 {digest}"))
}

async fn activate(state: &AppState, task_id: i64, stage: &SyncStage) -> Result<()> {
    let target_repo = state.layout.appstore_dir().to_path_buf();
    let mut revision = catalog::checkout_lock().write().await;
    let old = target_repo.with_file_name(format!("appstore-previous-{}", uuid::Uuid::new_v4()));
    let had_previous = target_repo.try_exists()?;
    if had_previous {
        ensure!(
            target_repo.symlink_metadata()?.is_dir(),
            "expected a local directory"
        );
        std::fs::rename(&target_repo, &old)?;
    }
    if let Err(err) = std::fs::rename(&stage.0, &target_repo) {
        if had_previous {
            std::fs::rename(&old, &target_repo)?;
        }
        return Err(err.into());
    }
    state.catalog.invalidate_cache();
    *revision = revision.wrapping_add(1);
    if had_previous {
        append_log(
            &state.db,
            task_id,
            &format!("Previous store retained at {}", old.display()),
        );
    }
    append_log(
        &state.db,
        task_id,
        &format!(
            "[armilore] 已切换应用商店目录至: {}",
            state.catalog.catalog_dir().display()
        ),
    );

    Ok(())
}
