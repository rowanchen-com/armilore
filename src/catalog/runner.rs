//! Runs a catalog action as a background task: `bash run.sh <action>` in the package
//! directory, with the prepared `ARG_*` environment and password stdin, a 30-minute timeout
//! and at most 512 KiB of combined output. Dev mode and Windows only simulate the run.

use crate::catalog::actions::PreparedAction;
use crate::catalog::{ActionSpec, AppPackage};
use crate::db::Database;
use crate::state::AppState;
use anyhow::Result;
use chrono::Utc;
use rusqlite::params;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

const TASK_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_TASK_OUTPUT: usize = 512 * 1024;

/// A queued action, plus the caller recorded in its final audit row.
pub struct Run {
    pub task_id: i64,
    pub package: AppPackage,
    pub action: ActionSpec,
    pub prepared: PreparedAction,
    /// Audit target; empty means the package id.
    pub target: String,
    pub actor: String,
    pub ip: String,
}

/// The package directory and its `run.sh`, canonicalized and confined to the catalog
/// directory.
pub fn app_paths(state: &AppState, package: &AppPackage) -> Result<(PathBuf, PathBuf), String> {
    let catalog = state
        .catalog
        .catalog_dir()
        .canonicalize()
        .map_err(|err| format!("catalog directory unavailable: {err}"))?;
    let dir = catalog
        .join(&package.id)
        .canonicalize()
        .map_err(|err| format!("package directory unavailable: {err}"))?;
    if !dir.starts_with(&catalog) {
        return Err("package directory is outside the catalog".into());
    }
    let script = dir
        .join("run.sh")
        .canonicalize()
        .map_err(|err| format!("run.sh unavailable: {err}"))?;
    if !script.starts_with(&dir) || !script.is_file() {
        return Err("run.sh is not a regular file inside the package directory".into());
    }
    Ok((dir, script))
}

/// Records a `running` task, unless the package already has one. The check and the insert
/// share one connection lock, so two requests cannot both queue work for the same package.
pub fn queue(db: &Database, package: &str, action: &str, target: &str) -> Result<Option<i64>> {
    let now = Utc::now().timestamp();
    let initial_output = format!("[armilore] queued action '{action}' for '{package}'\n");
    db.with_conn(|c| {
        let running: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE package = ?1 AND status = 'running')",
            [package],
            |r| r.get(0),
        )?;
        if running {
            return Ok(None);
        }
        c.execute(
            "INSERT INTO tasks (package, action, target, status, output, created_at)
             VALUES (?1, ?2, ?3, 'running', ?4, ?5)",
            params![package, action, target, initial_output, now],
        )?;
        Ok(Some(c.last_insert_rowid()))
    })
}

/// Runs the action in the background. When it ends, stores the install state, then the task
/// result, then an audit row, in that order: clients poll `/tasks` and then read `/apps`, so
/// a success must never be visible while `installed` still has the previous value.
pub fn spawn(state: AppState, run: Run) {
    tokio::spawn(async move {
        let Run {
            task_id,
            package,
            action,
            prepared,
            target,
            actor,
            ip,
        } = run;
        let (status, output) = execute_action(&state, &package, &action, &prepared).await;
        let done = Utc::now().timestamp();
        if status == "success"
            && let Some(installed) = prepared.installed_hint
        {
            let actual = if installed {
                prepared.selected_version.as_str()
            } else {
                ""
            };
            if let Err(err) = state
                .catalog
                .set_app_installed(&package.id, installed, actual)
            {
                tracing::error!("persist app state for {}: {err}", package.id);
            }
        }
        if let Err(err) = state.db.with_conn(|c| {
            c.execute(
                "UPDATE tasks SET status = ?1, output = ?2, finished_at = ?3 WHERE id = ?4",
                params![status, output, done, task_id],
            )?;
            Ok(())
        }) {
            tracing::error!("finalize task {task_id}: {err}");
        }
        state.db.log_operation(
            "task",
            &action.id,
            if target.is_empty() {
                &package.id
            } else {
                &target
            },
            &actor,
            &ip,
            &status,
        );
    });
}

/// Returns the final task status (`success` or `failed`) and its output.
async fn execute_action(
    state: &AppState,
    package: &AppPackage,
    action: &ActionSpec,
    prepared: &PreparedAction,
) -> (String, String) {
    if state.dev_mode || cfg!(windows) {
        tokio::time::sleep(Duration::from_millis(650)).await;
        return (
            "success".to_string(),
            format!(
                "[armilore] action '{}' on '{}' completed in local preview mode.\n[armilore] no host changes were made.\n",
                action.id, package.id
            ),
        );
    }

    let (dir, script) = match app_paths(state, package) {
        Ok(paths) => paths,
        Err(err) => return ("failed".to_string(), format!("[armilore] {err}\n")),
    };
    let mut command = Command::new("bash");
    command
        .arg(&script)
        .arg(&action.id)
        .current_dir(&dir)
        .env("ARMILORE_ROOT", &state.layout.root)
        .env("ARMILORE_DEPLOYMENT", &package.deployment)
        .env("ARMILORE_APP_VERSION", &prepared.selected_version);
    if let Some(tag) = state
        .catalog
        .release_tag(&package.id, &prepared.selected_version)
    {
        command.env("ARMILORE_RELEASE_TAG", tag);
    }
    for (key, value) in &prepared.env {
        command.env(key, value);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            return (
                "failed".to_string(),
                format!("[armilore] cannot start run.sh: {err}\n"),
            );
        }
    };
    if let Some(stdin) = prepared.stdin.as_deref() {
        if let Some(mut pipe) = child.stdin.take() {
            if let Err(err) = pipe.write_all(stdin.as_bytes()).await {
                return (
                    "failed".to_string(),
                    format!("[armilore] cannot send action parameters: {err}\n"),
                );
            }
            let _ = pipe.shutdown().await;
        }
    } else {
        let _ = child.stdin.take();
    }

    match tokio::time::timeout(TASK_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => {
            let text = combine_output(&out.stdout, &out.stderr);
            if out.status.success() {
                ("success".to_string(), text)
            } else {
                (
                    "failed".to_string(),
                    format!("{text}\n[armilore] run.sh exited with {}", out.status),
                )
            }
        }
        Ok(Err(err)) => (
            "failed".to_string(),
            format!("[armilore] run.sh failed: {err}\n"),
        ),
        Err(_) => (
            "failed".to_string(),
            format!(
                "[armilore] action timed out after {} seconds\n",
                TASK_TIMEOUT.as_secs()
            ),
        ),
    }
}

/// Stdout, then stderr on a new line, cut to [`MAX_TASK_OUTPUT`] bytes at a character
/// boundary.
fn combine_output(stdout: &[u8], stderr: &[u8]) -> String {
    let mut text = String::from_utf8_lossy(stdout).into_owned();
    let err = String::from_utf8_lossy(stderr);
    if !err.is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&err);
    }
    if text.len() > MAX_TASK_OUTPUT {
        let mut cut = MAX_TASK_OUTPUT;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n[armilore] output truncated\n");
    }
    text
}
