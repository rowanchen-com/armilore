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
    let input = prepared.stdin.as_deref();
    let secrets = prepared.secrets();
    let mut stdout_filter = Redactor::new(Pipe::Stdout, &secrets);
    let mut stderr_filter = Redactor::new(Pipe::Stderr, &secrets);
    let mut log = TaskOutput::default();
    // An arbitrary Compose document can contain credentials that are not
    // manifest fields. Only expose fixed milestones for that separate input.
    let custom_compose = temp_compose_path.is_some();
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
                    n = stdout.read(&mut a), if out => {
                        let n = n?;
                        out = n > 0;
                        if out {
                            if custom_compose || transactional {
                                dirty |= milestone.record(&a[..n]);
                            }
                            if !custom_compose {
                                dirty |= stdout_filter.push(&a[..n], &mut log);
                            }
                        }
                    },
                    n = stderr.read(&mut b), if err => {
                        let n = n?;
                        err = n > 0;
                        if err && !custom_compose {
                            dirty |= stderr_filter.push(&b[..n], &mut log);
                        }
                    },
                    _ = tick.tick(), if dirty => {
                        let text = if custom_compose { milestone.text() } else { log.text() };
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
    let mut text = if custom_compose {
        milestone.text()
    } else {
        let complete = matches!(&result, Some(Ok(Ok(exit))) if exit.code().is_some());
        stdout_filter.finish(complete, &mut log);
        stderr_filter.finish(complete, &mut log);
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
/// Custom Compose tasks only expose predefined lifecycle milestones. Keep a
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
            // Only fixed messages may be copied into the Compose summary.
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
            "[armilore] Custom Compose output restricted to lifecycle events.".to_owned();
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pipe {
    Stdout,
    Stderr,
}

/// Each pipe needs its own byte window. A read from the other pipe must
/// neither release a possible password prefix nor interrupt a match.
struct Redactor<'a> {
    pipe: Pipe,
    secrets: &'a [&'a [u8]],
    max_len: usize,
    tail: Vec<u8>,
    covered: usize,
}

const REDACTED: &[u8] = b"[REDACTED]";

impl<'a> Redactor<'a> {
    fn new(pipe: Pipe, secrets: &'a [&'a [u8]]) -> Self {
        Self {
            pipe,
            secrets,
            max_len: secrets.iter().map(|secret| secret.len()).max().unwrap_or(0),
            tail: Vec::new(),
            covered: 0,
        }
    }

    fn push(&mut self, bytes: &[u8], log: &mut TaskOutput) -> bool {
        if self.max_len == 0 {
            log.push(self.pipe, bytes);
            return !bytes.is_empty();
        }
        self.tail.extend_from_slice(bytes);
        self.drain(false, log)
    }

    fn drain(&mut self, eof: bool, log: &mut TaskOutput) -> bool {
        let mut clean = Vec::with_capacity(self.tail.len());
        let mut pos = 0;
        while pos < self.tail.len() {
            let rest = &self.tail[pos..];
            // Retain up to max_len - 1 bytes. Release unambiguous suffixes
            // immediately so a complete progress line never waits for more I/O.
            if !eof
                && rest.len() < self.max_len
                && self
                    .secrets
                    .iter()
                    .any(|secret| secret.len() > rest.len() && secret.starts_with(rest))
            {
                break;
            }
            // Check starts inside an existing match, too. Overlapping secrets
            // extend the same masked span, even when they cross a read boundary.
            let matched = self
                .secrets
                .iter()
                .filter(|secret| rest.starts_with(secret))
                .map(|secret| secret.len())
                .max()
                .unwrap_or(0);
            if self.covered == 0 {
                if matched == 0 {
                    clean.push(rest[0]);
                } else {
                    clean.extend_from_slice(REDACTED);
                }
            }
            self.covered = self.covered.max(matched).saturating_sub(1);
            pos += 1;
        }
        self.tail.drain(..pos);
        log.push(self.pipe, &clean);
        !clean.is_empty()
    }

    fn finish(mut self, complete: bool, log: &mut TaskOutput) {
        if complete {
            self.drain(true, log);
        } else if !self.tail.is_empty() && self.covered == 0 {
            // Cancellation, timeout or a pipe error may have cut a password
            // short. The only bytes held back are a possible secret prefix.
            log.push(self.pipe, REDACTED);
        }
    }
}

/// Keep recent diagnostics even if a long-running installer floods its output pipes.
#[derive(Default)]
struct TaskOutput {
    bytes: std::collections::VecDeque<u8>,
    partial: [Vec<u8>; 2],
    last: Option<Pipe>,
    truncated: bool,
}
impl TaskOutput {
    fn push(&mut self, pipe: Pipe, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        // Join sanitized lines per pipe so interleaved reads cannot split a
        // progress marker, a diagnostic or a multibyte character. Bound long
        // lines too, even if the child never prints a newline.
        let line = &mut self.partial[pipe as usize];
        let start = line.len();
        line.extend_from_slice(data);
        let mut end = data
            .iter()
            .rposition(|&b| b == b'\n')
            .map_or(0, |i| start + i + 1);
        if line.len() - end >= 8192 {
            // The final UTF-8 character may still be incomplete.
            end = line
                .iter()
                .rposition(|&b| b & 0xc0 != 0x80)
                .filter(|&i| line.len() - i <= 4)
                .unwrap_or(line.len());
        }
        if end == 0 {
            return;
        }
        if self.last.is_some_and(|last| last != pipe) && self.bytes.back() != Some(&b'\n') {
            self.bytes.push_back(b'\n');
        }
        self.last = Some(pipe);
        self.bytes.extend(line.drain(..end));
        let overflow = self.bytes.len().saturating_sub(MAX_TASK_OUTPUT);
        if overflow > 0 {
            self.bytes.drain(..overflow);
            self.truncated = true;
        }
    }
    fn text(&mut self) -> String {
        let mut text = String::from_utf8_lossy(self.bytes.make_contiguous()).into_owned();
        // Include incomplete lines in live snapshots without committing their
        // position until a newline arrives. Keep the pipes separated.
        let order = match self.last {
            Some(Pipe::Stderr) => [Pipe::Stderr, Pipe::Stdout],
            _ => [Pipe::Stdout, Pipe::Stderr],
        };
        for pipe in order {
            let line = &self.partial[pipe as usize];
            if line.is_empty() {
                continue;
            }
            if !text.is_empty() && !text.ends_with('\n') && self.last != Some(pipe) {
                text.push('\n');
            }
            text.push_str(&String::from_utf8_lossy(line));
        }
        if self.truncated || text.len() > MAX_TASK_OUTPUT {
            const PREFIX: &str = "[armilore] earlier output truncated\n";
            let skip = (text.len() + PREFIX.len()).saturating_sub(MAX_TASK_OUTPUT);
            text.replace_range(..text.ceil_char_boundary(skip), PREFIX);
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_are_hidden_at_every_chunk_boundary_and_in_live_snapshots() {
        let diagnostic = concat!(
            "Insufficient available RAM for SQL compilation (need at least 2048 MiB, available 800 MiB)\n",
            "Need at least 20480 MiB free in /var/tmp (available 123 MiB)\n",
            "TCP port 3306 is already in use\n",
        );
        let secret = "密码X#984";
        let secrets = [secret.as_bytes()];
        for split in 0..=secret.len() {
            let mut log = TaskOutput::default();
            let mut filter = Redactor::new(Pipe::Stderr, &secrets);
            filter.push(diagnostic.as_bytes(), &mut log);
            filter.push(&secret.as_bytes()[..split], &mut log);
            if split < secret.len() {
                assert_eq!(log.text(), diagnostic);
            }
            filter.push(&secret.as_bytes()[split..], &mut log);
            assert_eq!(log.text(), format!("{diagnostic}[REDACTED]"));
            filter.finish(true, &mut log);
            assert_eq!(log.text(), format!("{diagnostic}[REDACTED]"));
        }
    }

    #[test]
    fn handles_shared_prefixes_overlaps_and_adjacent_passwords_one_byte_at_a_time() {
        let secrets: &[&[u8]] = &[b"abc", b"abcdef", b"efgh", b"z"];
        let mut filter = Redactor::new(Pipe::Stdout, secrets);
        let mut log = TaskOutput::default();
        for byte in b"abc abcdefghzz abc" {
            filter.push(std::slice::from_ref(byte), &mut log);
            assert!(filter.tail.len() < filter.max_len);
            assert!(!log.text().contains("abc"));
        }
        filter.finish(true, &mut log);
        assert_eq!(
            log.text(),
            "[REDACTED] [REDACTED][REDACTED][REDACTED] [REDACTED]"
        );
    }

    #[test]
    fn interleaved_pipes_preserve_utf8_and_lifecycle_markers() {
        let secrets: &[&[u8]] = &[b"pw1234"];
        let mut out = Redactor::new(Pipe::Stdout, secrets);
        let mut err = Redactor::new(Pipe::Stderr, secrets);
        let mut log = TaskOutput::default();
        out.push(b"[prog", &mut log);
        err.push(b"error pw12", &mut log);
        out.push(b"ress] 55\npw", &mut log);
        assert!(log.text().contains("[progress] 55\n"));
        assert!(!log.text().contains("pw"));
        err.push(b"34\n", &mut log);
        out.push(b"1234\n[roll", &mut log);
        err.push(&"警告".as_bytes()[..2], &mut log);
        out.push(b"back] restored\n", &mut log);
        err.push(&"警告".as_bytes()[2..], &mut log);
        out.finish(true, &mut log);
        err.finish(true, &mut log);
        let text = log.text();
        assert_eq!(
            text,
            "[progress] 55\nerror [REDACTED]\n[REDACTED]\n[rollback] restored\n警告"
        );
        assert_eq!(
            reported_recovery("install", &text, "failed"),
            Some("restored")
        );
    }

    #[test]
    fn interrupted_prefix_is_masked_but_normal_eof_keeps_unmatched_text() {
        for complete in [true, false] {
            let mut log = TaskOutput::default();
            let mut filter = Redactor::new(Pipe::Stdout, &[b"password"]);
            filter.push(b"reason: pass", &mut log);
            assert_eq!(log.text(), "reason: ");
            filter.finish(complete, &mut log);
            assert_eq!(
                log.text(),
                if complete {
                    "reason: pass"
                } else {
                    "reason: [REDACTED]"
                }
            );
        }
    }

    #[test]
    fn truncation_bounds_expanding_replacements_and_keeps_latest_diagnostic() {
        let mut log = TaskOutput::default();
        let mut filter = Redactor::new(Pipe::Stdout, &[b"@"]);
        for _ in 0..8 {
            filter.push(&[b'@'; 8192], &mut log);
        }
        filter.push(b"\nport in use", &mut log);
        filter.finish(true, &mut log);
        let text = log.text();
        assert!(text.len() <= MAX_TASK_OUTPUT);
        assert!(text.starts_with("[armilore] earlier output truncated\n"));
        assert!(!text.contains('@'));
        assert!(text.ends_with("[REDACTED]\nport in use"));
    }
}
