//! Web upgrades run in a transient service outside the panel's cgroup. The
//! installer owns the binary switch and recovery, including a failed restart.
mod recovery;
pub mod release;
pub(crate) mod space;

use crate::config::{Layout, random_alnum};
use crate::ops::write_atomic;
use crate::state::AppState;
use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

pub(crate) const UNIT: &str = "armilore-panel-update.service";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Pending,
    Running,
    Backup,
    Restarting,
    Success,
    Failed,
    Restored,
}

#[derive(Serialize, Deserialize)]
struct Job {
    id: String,
    #[serde(default)]
    audit_id: Option<i64>,
    state: Phase,
    target: release::Target,
    started_at: i64,
    finished_at: Option<i64>,
    message: String,
}

impl Job {
    fn read(layout: &Layout) -> Result<Option<Self>> {
        use std::io::Read;
        match crate::ops::reader::open(layout.recovery_dir.join("panel-update.json")) {
            Ok(file) => {
                ensure!(file.metadata()?.is_file(), "invalid update state");
                let mut bytes = Vec::new();
                file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
                ensure!(bytes.len() <= 1024 * 1024, "oversized update state");
                let job: Self = serde_json::from_slice(&bytes)?;
                ensure!(valid_id(&job.id), "invalid update id");
                Ok(Some(job))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn save(&self, layout: &Layout) -> Result<()> {
        write_atomic(
            &layout.recovery_dir.join("panel-update.json"),
            &serde_json::to_vec(self)?,
        )
    }

    fn finish(&mut self, layout: &Layout, result: &Result<()>) -> Result<()> {
        let finished = Timestamp::now().as_second();
        self.finished_at = Some(finished);
        self.state = match result {
            Ok(()) => Phase::Success,
            Err(_) if self.state == Phase::Restored => Phase::Restored,
            Err(error) => {
                self.message = error.to_string();
                Phase::Failed
            }
        };
        self.save(layout)?;
        if let Some(id) = self.audit_id
            && let Err(error) = self.audit_result(layout, id, finished)
        {
            tracing::error!("could not record panel update {} result: {error}", self.id);
        }
        Ok(())
    }

    fn audit_target(&self) -> String {
        format!(
            "v{} #{} · {}",
            self.target.latest, self.target.build_id, self.id
        )
    }

    // Record the result only after the installer has switched or restored the database.
    fn audit_result(&self, layout: &Layout, id: i64, finished: i64) -> Result<()> {
        let (action, status) = match self.state {
            Phase::Success => ("upgrade", "success"),
            Phase::Restored => ("upgrade_restored", "failed"),
            Phase::Failed => ("upgrade", "failed"),
            _ => return Ok(()),
        };
        let db = rusqlite::Connection::open_with_flags(
            layout.db_path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.busy_timeout(Duration::from_secs(5))?;
        crate::db::require_panel_database(&db)?;
        // Copy the initiating identity only from its corresponding audit row.
        // An administrator who cleared that log should not see it re-created.
        db.execute(
            "INSERT INTO operation_logs (resource, action, target, actor, auth_type, client_ip, status, created_at)
             SELECT resource, ?3, target, actor, auth_type, client_ip, ?4, ?5
               FROM operation_logs
              WHERE id = ?1 AND target = ?2 AND resource = 'panel' AND action = 'upgrade_start' AND status = 'success'",
            rusqlite::params![id, self.audit_target(), action, status, finished],
        )?;
        Ok(())
    }

    fn running(&self) -> bool {
        matches!(
            self.state,
            Phase::Pending | Phase::Running | Phase::Backup | Phase::Restarting
        )
    }

    fn backup(&self, layout: &Layout, ext: &str) -> PathBuf {
        recovery::path(layout, &self.id, ext)
    }
}

// Locks are released by the kernel even after a crash. Never unlink the lock
// inode while another process might have it open.
fn coordination_file(layout: &Layout) -> Result<File> {
    Ok(OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(layout.recovery_dir.join("panel-update.lock"))?)
}

fn queued(job: &Job) -> bool {
    job.state == Phase::Pending
        && (0..30).contains(&Timestamp::now().as_second().saturating_sub(job.started_at))
}

fn valid_id(id: &str) -> bool {
    id.len() == 24 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub fn status(state: &AppState) -> Result<Value> {
    let layout = &state.layout;
    let Some(mut job) = Job::read(layout)? else {
        return Ok(json!({"state":"idle", "running":false}));
    };
    if job.running() && !queued(&job) {
        let lock = coordination_file(layout)?;
        if lock.try_lock().is_ok() {
            // Re-read under lock so a just-finished job cannot be marked failed.
            job = Job::read(layout)?.context("missing update state")?;
            if job.running() && !queued(&job) {
                let _ = fs::remove_file(job.backup(layout, "download"));
                job.finish(layout, &Err(anyhow::anyhow!("update service interrupted")))?;
            }
        }
    }
    let downloaded = if job.state == Phase::Running {
        fs::metadata(job.backup(layout, "download"))
            .ok()
            .map(|m| m.len())
    } else {
        None
    };
    Ok(json!({
        "state":job.state, "id":job.id, "running":job.running(),
        "started_at":job.started_at, "finished_at":job.finished_at,
        "target":job.target, "message":job.message, "downloaded":downloaded,
    }))
}

pub(crate) struct AccessGuard {
    _local: tokio::sync::OwnedMutexGuard<()>,
    _installer: File,
}

/// The CLI does not write a web job. Share its flock while changing the
/// listener or certificate so it cannot snapshot a partially applied change.
pub(crate) fn lock_access_change(state: &AppState) -> Result<AccessGuard> {
    let local = crate::ops::try_lock_resource("panel-upgrade").context("panel update is busy")?;
    use std::os::unix::fs::OpenOptionsExt;
    let installer = OpenOptions::new()
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .write(true)
        .create(true)
        .truncate(false)
        .open("/run/armilore-installer.lock")?;
    installer.try_lock().context("panel installer is busy")?;
    ensure!(status(state)?["running"] != true, "panel update is running");
    Ok(AccessGuard {
        _local: local,
        _installer: installer,
    })
}

pub(crate) async fn start(
    state: &AppState,
    target: release::Target,
    actor: &str,
    ip: &str,
    access: AccessGuard,
) -> Result<String> {
    let layout = &state.layout;
    let lock = coordination_file(layout)?;
    lock.try_lock().context("panel update is already running")?;
    ensure!(
        !Job::read(layout)?.as_ref().is_some_and(queued),
        "panel update is already queued"
    );
    ensure!(
        state.db.with_conn(crate::tasks::running_count)? == 0,
        "panel tasks are running"
    );
    state
        .db
        .with_conn(|db| space::estimate(layout, db, Some(target.size)))?
        .check()?;
    let executable = layout.panel_dir().join("bin/armilore");
    ensure!(
        executable.canonicalize()? == std::env::current_exe()?.canonicalize()?,
        "run the installed panel binary to use online updates"
    );
    let mut job = Job {
        id: random_alnum(24),
        audit_id: None,
        target,
        state: Phase::Pending,
        started_at: Timestamp::now().as_second(),
        finished_at: None,
        message: String::new(),
    };
    let mut command = tokio::process::Command::new("systemd-run");
    // Type=oneshot stays "activating" until the installer exits. The worker
    // waits for this lock, so the dispatch must only wait for queue acceptance.
    command.args([
        "--unit",
        UNIT,
        "--no-block",
        "--collect",
        "--service-type=oneshot",
    ]);
    command
        .env_clear()
        .env(
            "PATH",
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        )
        .env("HOME", "/root")
        .env("LANG", "C.UTF-8")
        .env("LC_ALL", "C.UTF-8");
    if let Ok(value) = std::env::var("ARMILORE_MIRROR")
        && !value.is_empty()
    {
        let mirror = url::Url::parse(&value)?;
        ensure!(
            mirror.scheme() == "https"
                && mirror.host_str().is_some()
                && mirror.username().is_empty()
                && mirror.password().is_none()
                && mirror.query().is_none()
                && mirror.fragment().is_none(),
            "invalid HTTPS release mirror"
        );
        command.arg(format!("--setenv=ARMILORE_MIRROR={mirror}"));
    }
    command
        .arg(&executable)
        .arg("internal-update")
        .arg(&job.id)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let dispatch: Result<()> = async {
        let output = tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .context("timed out queueing panel update")??;
        ensure!(
            output.status.success(),
            "cannot queue panel update: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
        Ok(())
    }
    .await;
    let audit = state.db.try_log_operation(
        "panel",
        "upgrade_start",
        &job.audit_target(),
        actor,
        ip,
        if dispatch.is_ok() {
            "success"
        } else {
            "failed"
        },
    );
    // The unit is waiting on our lock. Only a durably audited request may
    // publish a matching pending job, even if the API process exits early.
    let result = dispatch
        .and(audit.context("could not record update request"))
        .map(|id| job.audit_id = Some(id));
    if result.is_ok() {
        job.save(layout)?;
    } else {
        job.finish(layout, &result)?;
        result?;
    }
    // The pending job now protects access changes. Release the installer's
    // flock before waking the worker which must acquire it in install.sh.
    drop(access);
    drop(lock);
    Ok(job.id)
}

/// The CLI runs the staged binary, so the installed version need not have
/// this command. The installer holds the system-wide lock until it exits.
pub(crate) fn installer(root: PathBuf, snapshot: Option<&str>) -> Result<()> {
    let layout = Layout::new(root);
    let Some(id) = snapshot else {
        return recovery::print_probe(&layout);
    };
    ensure!(valid_id(id), "invalid update id");
    let lock = coordination_file(&layout)?;
    lock.try_lock().context("panel update is already running")?;
    ensure!(
        !Job::read(&layout)?.as_ref().is_some_and(queued),
        "panel update is already queued"
    );
    recovery::prepare(&layout, id)
}

/// Only invoked by the local transient unit and by its embedded installer.
/// No URL, file paths or shell fragments in argv.
pub fn worker(id: &str, snapshot: bool) -> Result<()> {
    ensure!(valid_id(id), "invalid update id");
    let layout = Layout::new(crate::cli::resolve_root(None));
    if snapshot {
        let mut job = Job::read(&layout)?.context("missing update state")?;
        ensure!(
            job.id == id && job.state == Phase::Running,
            "not the current update"
        );
        job.state = Phase::Backup;
        job.save(&layout)?;
        let result = recovery::prepare(&layout, id);
        if let Err(e) = &result {
            job.message = e.to_string();
        } else {
            job.state = Phase::Restarting;
        }
        job.save(&layout)?;
        return result;
    }
    let lock = coordination_file(&layout)?;
    lock.lock()?;
    let mut job = Job::read(&layout)?.context("missing update state")?;
    ensure!(
        job.id == id && queued(&job),
        "update was cancelled or expired"
    );
    job.state = Phase::Running;
    job.save(&layout)?;
    let result = install(&layout, &mut job).map_err(|error| {
        // The snapshot helper can explain a refusal more precisely than Bash's exit status.
        if let Ok(Some(saved)) = Job::read(&layout)
            && saved.id == job.id
            && !saved.message.is_empty()
        {
            return anyhow::Error::msg(saved.message);
        }
        error
    });
    let _ = fs::remove_file(job.backup(&layout, "download"));
    job.finish(&layout, &result)?;
    if result.is_ok() {
        for ext in ["sqlite", "json"] {
            let _ = fs::remove_file(job.backup(&layout, ext));
        }
    }
    result
}

fn install(layout: &Layout, job: &mut Job) -> Result<()> {
    let mut log = OpenOptions::new()
        .append(true)
        .create(true)
        .open(layout.logs_dir().join("panel-update.log"))?;
    writeln!(
        log,
        "\n[{}] {} · v{} #{} -> v{} #{}",
        Timestamp::now(),
        job.id,
        crate::config::VERSION,
        crate::config::BUILD_ID.unwrap_or("—"),
        job.target.latest,
        job.target.build_id
    )?;
    let mut cmd = std::process::Command::new("/bin/bash");
    cmd.args([
        "-s",
        "--",
        "--upgrade",
        "--yes",
        "--channel",
        "stable",
        "--url",
    ])
    .arg(job.target.url()?)
    .arg("--sha256")
    .arg(&job.target.sha256)
    .env_clear()
    .env(
        "PATH",
        "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    )
    .env("HOME", "/root")
    .env("LANG", "C.UTF-8")
    .env("LC_ALL", "C.UTF-8")
    .env("ARMILORE_ROOT", &layout.root)
    .env("ARMILORE_UPDATE_ID", &job.id)
    .env("ARMILORE_UPDATE_DOWNLOAD", job.backup(layout, "download"))
    .env("ARMILORE_UPDATE_VERSION", &job.target.latest)
    .env("ARMILORE_PREVIOUS_VERSION", crate::config::VERSION)
    .env("ARMILORE_UPDATE_BUILD", &job.target.build_id)
    .env("ARMILORE_UPDATE_COMMIT", &job.target.commit)
    .env_remove("ARMILORE_BINARY")
    .env_remove("ARMILORE_APPSTORE")
    .stdin(Stdio::piped())
    .stdout(log.try_clone()?)
    .stderr(log.try_clone()?);
    if let Ok(mirror) = std::env::var("ARMILORE_MIRROR")
        && !mirror.is_empty()
    {
        cmd.arg("--mirror").arg(mirror);
    }
    let mut child = cmd.spawn()?;
    let installer = include_str!("../install.sh").replace("\r\n", "\n");
    let write = child
        .stdin
        .take()
        .context("installer pipe unavailable")?
        .write_all(installer.as_bytes());
    let status = child.wait()?;
    let _ = writeln!(log, "[{}] {} · {status}", Timestamp::now(), job.id);
    // Reserved by the embedded installer only after the previous binary,
    // database and configuration were restored and its listener was checked.
    if status.code() == Some(42) {
        job.state = Phase::Restored;
    }
    ensure!(
        status.success(),
        "installer failed ({status}), see panel/logs/panel-update.log"
    );
    write?;
    Ok(())
}
