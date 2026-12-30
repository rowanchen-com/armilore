//! Execute a pinned recipe and drain both streams with a bounded output buffer.
use crate::catalog::actions::PreparedAction;
use crate::catalog::{ActionSpec, AppPackage};
use crate::state::AppState;
use rusqlite::params;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const TASK_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const RECOVERY_TIMEOUT: Duration = Duration::from_secs(90);

// The caller must retain the child and its process group ID until it has
// drained both output streams. Do not signal an already reaped group.
fn request_recovery(group: Option<u32>) -> bool {
    if let Some(pid) = group.filter(|pid| (2..=i32::MAX as u32).contains(pid)) {
        // SAFETY: the process was spawned with process_group(0). The worker
        // has not completed child.wait() and remains its only owner.
        return unsafe { libc::kill(-(pid as i32), libc::SIGTERM) == 0 };
    }
    false
}

const MAX_TASK_OUTPUT: usize = 512 * 1024;

fn can_recover(action: &str) -> bool {
    matches!(
        action,
        "install"
            | "upgrade"
            | "rollback"
            | "reconfigure"
            | "rebuild"
            | "restore"
            | "backup"
            | "add"
            | "remove"
    )
}

// Read the latest lifecycle marker before truncating long installer logs.
// The requested change and the recovery of its previous state are independent.
pub(crate) fn reported_recovery(action: &str, output: &str, status: &str) -> Option<&'static str> {
    if status == "success" || !can_recover(action) {
        return None;
    }
    output.lines().rev().find_map(|line| match line {
        "[rollback] started" if status == "running" => Some("restoring"),
        "[rollback] started" | "[rollback] failed" => Some("unconfirmed"),
        "[rollback] restored" => Some("restored"),
        "[rollback] stopped" => Some("stopped"),
        _ => None,
    })
}

/// Returns the final task status and its bounded, redacted output.
pub(super) async fn execute_action(
    state: &AppState,
    task_id: i64,
    package: &AppPackage,
    action: &ActionSpec,
    prepared: &PreparedAction,
    compose_override: Option<&str>,
    dir: &std::path::Path,
) -> (String, String) {
    let script = dir.join("run.sh");
    let release = if matches!(action.id.as_str(), "install" | "upgrade") {
        match package.runtime_release(dir, &prepared.selected_version) {
            Ok(tag) => tag,
            Err(err) => return ("failed".into(), format!("[armilore] {err:#}\n")),
        }
    } else {
        None
    };

    let mut control = match crate::tasks::Control::register(task_id) {
        Ok(control) => control,
        Err(err) => return ("failed".into(), format!("[armilore] {err}\n")),
    };
    // Write optional user-edited compose YAML to a private temp file for run.sh.
    let mut temp_compose_path: Option<PathBuf> = None;
    if let Some(yaml) = compose_override
        && !yaml.trim().is_empty()
    {
        let tmp_dir = state.layout.tmp_dir();
        let _ = std::fs::create_dir_all(tmp_dir);
        let p = tmp_dir.join(format!(
            "compose-task-{task_id}-{}.yml",
            uuid::Uuid::new_v4()
        ));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let written = options.open(&p).and_then(|mut file| {
            use std::io::Write;
            file.write_all(yaml.as_bytes())
        });
        if let Err(err) = written {
            if err.kind() != std::io::ErrorKind::AlreadyExists {
                let _ = std::fs::remove_file(&p);
            }
            return (
                "failed".to_string(),
                format!("[armilore] cannot write custom compose file: {err}\n"),
            );
        }
        temp_compose_path = Some(p);
    }

    let mut command = Command::new("bash");
    command
        .env_clear()
        .env(
            "PATH",
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        )
        .env("HOME", "/root")
        .env("LANG", "C.UTF-8")
        .env("LC_ALL", "C.UTF-8")
        .arg(&script)
        .arg(&action.id)
        .current_dir(dir)
        .env("ARMILORE_ROOT", &state.layout.root)
        .env("ARMILORE_APP_VERSION", &prepared.selected_version);
    for (key, value) in &prepared.env {
        command.env(key, value);
    }
    command.env_remove("ARMILORE_RELEASE_TAG");
    command.env_remove("ARMILORE_SOURCE_SHA256");
    // The service may be offline while a large snapshot is being written.
    let mut task_timeout = if package.deployment == "standalone"
        && matches!(
            action.id.as_str(),
            "backup" | "restore" | "dump" | "upgrade"
        ) {
        Duration::from_secs(6 * 60 * 60)
    } else {
        TASK_TIMEOUT
    };
    if let Some(release) = release {
        command.env("ARMILORE_RELEASE_TAG", release.tag);
        if let Some(digest) = release.source_sha256 {
            command.env("ARMILORE_SOURCE_SHA256", digest);
            task_timeout = Duration::from_secs(6 * 60 * 60);
        }
    }
    if let Some(ref p) = temp_compose_path {
        command.env("ARMILORE_CUSTOM_COMPOSE_FILE", p);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    command.process_group(0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            if let Some(p) = temp_compose_path {
                let _ = std::fs::remove_file(p);
            }
            return (
                "failed".to_string(),
                format!("[armilore] cannot start run.sh: {err}\n"),
            );
        }
    };
    let mut log = TaskOutput::default();
    let input = prepared.stdin.as_deref();
    let private_input = input.is_some() || compose_override.is_some();
    let transactional = (package.is_container()
        || matches!(
            package.lifecycle.rollback.as_str(),
            "automatic" | "automatic_and_manual"
        ))
        && can_recover(&action.id);
    let mut milestone = LifecycleProgress::default();
    let group = child.id();
    let mut execution = Box::pin(async {
        use std::io::Error;
        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| Error::other("missing stdout"))?;
        let mut stderr = child
            .stderr
            .take()
            .ok_or_else(|| Error::other("missing stderr"))?;
        let stdin = child.stdin.take();
        let send = async move {
            if let (Some(text), Some(mut pipe)) = (input, stdin) {
                pipe.write_all(text.as_bytes()).await?;
                pipe.shutdown().await?;
            }
            Ok::<_, Error>(())
        };
        let receive = async {
            let mut a = [0u8; 8192];
            let mut b = [0u8; 8192];
            let (mut out, mut err) = (true, true);
            let mut dirty = false;
            let mut tick = tokio::time::interval(Duration::from_millis(750));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            while out || err {
                tokio::select! {
                    n=stdout.read(&mut a),if out=>{
                        let n=n?;out=n>0;
                        if out {
                            if private_input || transactional {
                                dirty |= milestone.record(&a[..n]);
                            }
                            if !private_input {
                                log.push(&a[..n]);
                                dirty=true;
                            }
                        }
                    },
                    n=stderr.read(&mut b),if err=>{
                        let n=n?;err=n>0;
                        if err && !private_input {log.push(&b[..n]);dirty=true;}
                    },
                    _=tick.tick(),if dirty=>{
                        let text=if private_input { milestone.text() } else { log.text() };
                        if let Err(e)=state.db.with_conn(|c|{
                            c.execute("UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",params![text,task_id])?;
                            Ok(())
                        }){tracing::warn!("task log {task_id}: {e}");}
                        dirty=false;
                    }
                }
            }
            Ok::<_, Error>(())
        };
        // Keep the process group leader unreaped until the pipes are drained.
        // Cancellation while descendants hold the pipes can still stop the group.
        // An early installer exit may close stdin while recovery is still
        // writing to stdout. A broken pipe must not interrupt the EXIT trap.
        let (sent, received) = tokio::join!(send, receive);
        received?;
        let status = child.wait().await?;
        if status.success() {
            sent?;
        }
        Ok::<_, Error>(status)
    });
    let mut result = tokio::select! {
        biased;
        result = tokio::time::timeout(task_timeout, &mut execution) => Some(result),
        _ = control.requested() => None,
    };
    let mut drained = false;
    let mut forced = false;
    if matches!(&result, None | Some(Err(_))) && transactional && request_recovery(group) {
        // Keep reading the same pipes while the shell EXIT handler restores
        // the old image and waits for health. A closed pipe could abort it.
        match tokio::time::timeout(RECOVERY_TIMEOUT, &mut execution).await {
            Ok(Ok(exit)) => {
                drained = true;
                // A request racing with a completed commit must still allow
                // the runner to verify and record that deployment.
                if exit.success() {
                    result = Some(Ok(Ok(exit)));
                }
            }
            Ok(Err(_)) | Err(_) => forced = true,
        }
    }
    let requester = control.close();
    drop(execution);
    let aborted = drained
        || (!matches!(&result, Some(Ok(Ok(_))))
            && crate::tasks::stop_owned(&mut child).await.is_ok());
    if let Some(p) = temp_compose_path {
        let _ = std::fs::remove_file(p);
    }
    // Do not publish untrusted stdout for commands that received secrets, even on error.
    let mut text = if private_input {
        milestone.text()
    } else {
        log.text()
    };
    if transactional && matches!(milestone.recovery, Some("failed" | "started")) {
        text.push_str("\n[armilore] Prior deployment could not be confirmed. Check the service and its configuration before retrying.");
        return ("interrupted".into(), text);
    }
    if forced {
        text.push_str(
            "\n[rollback] failed\n[armilore] Recovery did not finish. Verify the deployment before retrying.",
        );
        return ("interrupted".into(), text);
    }
    let status = match result {
        None if aborted => {
            text.push_str(&format!("\n[armilore] Process stopped at the request of {}. Verify the application state before retrying.",requester.as_deref().unwrap_or("administrator")));
            "cancelled"
        }
        None => {
            text.push_str("\n[armilore] Could not verify process termination. Check host state.");
            "interrupted"
        }
        Some(Ok(Ok(exit))) if exit.success() => "success",
        Some(Ok(Ok(exit))) => {
            text.push_str(&format!("\n[armilore] run.sh exited with {exit}"));
            "failed"
        }
        Some(Ok(Err(err))) => {
            text.push_str(&format!("\n[armilore] run.sh failed: {err}"));
            "failed"
        }
        Some(Err(_)) => {
            text.push_str(&format!(
                "\n[armilore] timed out after {} seconds",
                task_timeout.as_secs()
            ));
            "failed"
        }
    };
    (status.to_owned(), text)
}

/// Track recovery even when cancellation races with a failed rollback.
/// Tasks with private stdin only expose predefined lifecycle milestones. Keep a
/// bounded partial line because an async read may split a marker at any byte.
#[derive(Default)]
struct LifecycleProgress {
    line: Vec<u8>,
    percent: u8,
    recovery: Option<&'static str>,
    milestones: Vec<&'static str>,
}

impl LifecycleProgress {
    fn record(&mut self, bytes: &[u8]) -> bool {
        let previous = (self.percent, self.recovery, self.milestones.len());
        for &b in bytes {
            if b != b'\n' {
                if self.line.len() < 32 {
                    self.line.push(b);
                }
                continue;
            }
            // Persist only these fixed messages. Never copy any part of a
            // private task's output (including client diagnostics) into the log.
            for event in ["[sql created]", "[sql exists]", "[sql check]"] {
                if self.line == event.as_bytes() && !self.milestones.contains(&event) {
                    self.milestones.push(event);
                }
            }
            let level = match self.line.as_slice() {
                b"[progress] 10" => 10,
                b"[progress] 15" => 15,
                b"[progress] 25" => 25,
                b"[progress] 50" => 50,
                b"[progress] 55" => 55,
                b"[progress] 65" => 65,
                b"[progress] 70" => 70,
                b"[progress] 75" => 75,
                b"[progress] 80" => 80,
                b"[progress] 85" => 85,
                b"[progress] 100" => 100,
                b"[rollback] started" => {
                    self.recovery = Some("started");
                    0
                }
                b"[rollback] restored" => {
                    self.recovery = Some("restored");
                    0
                }
                b"[rollback] stopped" => {
                    self.recovery = Some("stopped");
                    0
                }
                b"[rollback] failed" => {
                    self.recovery = Some("failed");
                    0
                }
                _ => 0,
            };
            self.percent = self.percent.max(level);
            self.line.clear();
        }
        previous != (self.percent, self.recovery, self.milestones.len())
    }

    fn text(&self) -> String {
        let mut text =
            "[armilore] Output hidden because the task contains private input.".to_owned();
        if self.percent != 0 {
            text.push_str(&format!("\n[progress] {}", self.percent));
        }
        for event in &self.milestones {
            text.push('\n');
            text.push_str(event);
        }
        if let Some(recovery) = self.recovery {
            text.push_str(&format!("\n[rollback] {recovery}"));
        }
        text
    }
}

/// Keep recent diagnostics even if a long-running installer floods its output pipes.
#[derive(Default)]
struct TaskOutput {
    bytes: std::collections::VecDeque<u8>,
    truncated: bool,
}
impl TaskOutput {
    fn push(&mut self, data: &[u8]) {
        let overflow = (self.bytes.len() + data.len()).saturating_sub(MAX_TASK_OUTPUT);
        if overflow > 0 {
            self.bytes.drain(..overflow);
            self.truncated = true;
        }
        self.bytes.extend(data);
    }
    fn text(&mut self) -> String {
        let prefix = if self.truncated {
            "[armilore] earlier output truncated\n"
        } else {
            ""
        };
        format!(
            "{prefix}{}",
            String::from_utf8_lossy(self.bytes.make_contiguous())
        )
    }
}
