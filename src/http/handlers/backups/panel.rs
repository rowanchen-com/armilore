use super::*;
use crate::{http::extract::AdminSession, ops};
use anyhow::{Context, Result, ensure};
use axum::{Json, body::Body};
use futures_util::StreamExt;
use serde::Deserialize;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

#[derive(Deserialize)]
pub(super) struct Target {
    id: i64,
    revision: i64,
}

pub(super) async fn cloud(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(target): Json<Target>,
) -> ApiResult {
    let ip = client_ip(&headers);
    let audit = ops::Audit {
        scope: "backup",
        action: "panel.cloud",
        target: "panel",
        actor: &user.username,
        ip: &ip,
    };
    let record = ops::run_audited(&state.db, "backup", audit, || async {
        ensure!(target.id > 0, "choose a storage account");
        state
            .db
            .with_conn(|c| crate::storage::targets::verify(c, target.id, target.revision))?;
        crate::backups::create_backup(&state, "panel", "panel", target.id, "", None).await
    })
    .await?;
    ok_value(record)
}

pub(super) async fn import(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    body: Body,
) -> ApiResult {
    let ip = client_ip(&headers);
    let name = format!(
        "armilore-db-import-{}.sqlite",
        uuid::Uuid::new_v4().simple()
    );
    let _guard = ops::try_lock_resource("panel-import")
        .ok_or_else(|| ApiError::conflict("import in progress"))?;
    let result = receive(&state, &name, body).await;
    state.db.try_log_operation(
        "backup",
        "panel.import",
        &name,
        &user.username,
        &ip,
        if result.is_ok() { "success" } else { "failed" },
    )?;
    result?;
    ok_value(json!({"name":name}))
}
async fn receive(state: &AppState, name: &str, body: Body) -> Result<()> {
    const LIMIT: u64 = 1024 * 1024 * 1024;
    let dir = &state.layout.backup_dir;
    ensure!(dir.symlink_metadata()?.is_dir(), "invalid backup directory");
    let stage = crate::files::Staging::new(dir)?;
    let path = stage.path().join("input");
    let mut file = tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)
        .await?;
    let mut stream = body.into_data_stream();
    let mut size = 0;
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(180), stream.next()).await? {
        let chunk = chunk?;
        size += chunk.len() as u64;
        ensure!(size <= LIMIT, "panel imports must not exceed 1 GiB");
        file.write_all(&chunk).await?;
    }
    file.sync_all().await?;
    drop(file);
    let state = state.clone();
    let name = name.to_owned();
    tokio::task::spawn_blocking(move || {
        let _stage = stage;
        let digest = snapshots::digest(&path)?;
        snapshots::import_snapshot(&state, &name, &path, &digest)
    })
    .await?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Restore {
    name: String,
    sha: String,
    confirm: String,
    keep_agents: bool,
}
pub(super) async fn restore(
    State(state): State<AppState>,
    AdminSession(user): AdminSession,
    headers: HeaderMap,
    Json(input): Json<Restore>,
) -> ApiResult {
    if input.name != input.confirm || !snapshots::valid_name(&input.name) {
        return Err(ApiError::bad_request("confirm snapshot name"));
    }
    let _guard =
        ops::try_lock_resource("backup").ok_or_else(|| ApiError::conflict("backup in progress"))?;
    let executable = state.layout.panel_dir().join("bin/armilore");
    let check = state.clone();
    let name = input.name.clone();
    let sha = input.sha.clone();
    tokio::task::spawn_blocking(move || -> Result<()> {
        let path = check.layout.backup_dir.join(&name);
        let revision = ops::file_revision(&path.symlink_metadata()?)?;
        ensure!(
            snapshots::verify(&check, &name, &revision)? == sha,
            "snapshot digest changed"
        );
        ensure!(
            check.db.with_conn(crate::tasks::running_count)? == 0,
            "wait for running tasks before restoring"
        );
        Ok(())
    })
    .await
    .map_err(|_| ApiError::internal("snapshot verification interrupted"))??;
    let ip = client_ip(&headers);
    state.db.try_log_operation(
        "backup",
        "panel.restore",
        &input.name,
        &user.username,
        &ip,
        "requested",
    )?;
    let result = dispatch(&state, &executable, &input).await;
    state.db.try_log_operation(
        "backup",
        "panel.restore",
        &input.name,
        &user.username,
        &ip,
        if result.is_ok() { "queued" } else { "failed" },
    )?;
    result?;
    ok_value(json!({"queued":true}))
}

async fn dispatch(state: &AppState, exe: &std::path::Path, input: &Restore) -> Result<()> {
    use tokio::process::Command;
    ensure!(
        exe.canonicalize()? == std::env::current_exe()?.canonicalize()?,
        "offline restore requires the installed service"
    );
    let pid = Command::new("systemctl")
        .args(["show", "--property=MainPID", "--value", "armilore.service"])
        .output()
        .await?;
    ensure!(
        pid.status.success()
            && String::from_utf8_lossy(&pid.stdout).trim() == std::process::id().to_string(),
        "unexpected panel service"
    );
    let root = state.layout.root.to_str().context("invalid root")?;
    ensure!(
        root.starts_with('/')
            && root
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)),
        "use CLI for custom installation directories"
    );
    let mut cmd = Command::new("systemd-run");
    cmd.env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .args([
            "--unit=armilore-panel-restore.service",
            "--no-block",
            "--collect",
            "--service-type=oneshot",
        ])
        .arg(exe)
        .args([
            "internal-restore",
            "--root",
            root,
            "--backup",
            &input.name,
            "--sha256",
            &input.sha,
            "--confirm",
        ]);
    if input.keep_agents {
        cmd.arg("--keep-agents");
    }
    let output = cmd.output().await?;
    ensure!(
        output.status.success(),
        "cannot schedule offline panel restore"
    );
    Ok(())
}
