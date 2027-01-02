//! Show real Docker progress during pulls, pushes and builds. The CLI may omit
//! byte counts on pipes. Never turn the number of observed layers into a byte percentage.
use crate::db::Database;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub(super) struct Transfer<'a> {
    publish: &'a (dyn Fn(String) + Sync),
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    compose: bool,
    layers: Vec<(String, String)>,
    build: Option<std::collections::VecDeque<String>>,
    summary: String,
    flushed: Option<Instant>,
}

impl State {
    fn update(&mut self, line: &[u8]) {
        let Ok(text) = std::str::from_utf8(line) else {
            return;
        };
        let text = text.trim();
        if text.is_empty() || text.chars().any(char::is_control) {
            return;
        }
        if let Some(lines) = &mut self.build {
            // Compose can echo expanded commands, environment and diagnostics.
            // Publish only lifecycle records and BuildKit step numbers/status.
            let event;
            let text = if self.compose {
                let mut words = text.split_ascii_whitespace();
                let first = words.next().unwrap_or_default();
                let second = words.next().unwrap_or_default();
                let third = words.next().unwrap_or_default();
                if matches!(first, "Image" | "Container" | "Network" | "Volume")
                    && super::image(second)
                    && matches!(
                        third,
                        "Pulling"
                            | "Pulled"
                            | "Building"
                            | "Built"
                            | "Creating"
                            | "Created"
                            | "Recreating"
                            | "Recreated"
                            | "Starting"
                            | "Started"
                            | "Waiting"
                            | "Healthy"
                            | "Stopping"
                            | "Stopped"
                            | "Running"
                            | "Error"
                    )
                {
                    event = format!("{first} {second} {third}");
                } else if first
                    .strip_prefix('#')
                    .is_some_and(|n| n.parse::<u32>().is_ok())
                {
                    event = format!(
                        "Build {first} {}",
                        if matches!(second, "DONE" | "CACHED" | "ERROR" | "CANCELED") {
                            second
                        } else {
                            "…"
                        }
                    );
                } else {
                    return;
                }
                if lines.back() == Some(&event) {
                    return;
                }
                event.as_str()
            } else {
                text
            };
            if lines.len() == 24 {
                lines.pop_front();
            }
            lines.push_back(text.chars().take(384).collect());
            return;
        }
        if text.starts_with("Digest: ")
            || text.starts_with("Status: ")
            || text.starts_with("Using default tag: ")
            || text.contains(": Pulling from ")
            || text.starts_with("The push refers to repository")
        {
            self.summary = text.to_owned();
        } else if let Some((id, status)) = text.split_once(": ")
            && (12..=64).contains(&id.len())
            && id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            if let Some((_, last)) = self.layers.iter_mut().find(|(layer, _)| layer == id) {
                *last = status.to_string();
            } else if self.layers.len() < 256 {
                self.layers.push((id.to_string(), status.to_string()));
            }
        }
    }
    fn snapshot(&self) -> String {
        if let Some(lines) = &self.build {
            return lines
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("\n");
        }
        let mut output = self.summary.clone();
        for (id, status) in &self.layers {
            if !output.is_empty() {
                output.push('\n');
            }
            output.push_str(id);
            output.push_str(": ");
            output.extend(status.chars().take(192));
        }
        output
    }
}

impl<'a> Transfer<'a> {
    pub(super) fn new(publish: &'a (dyn Fn(String) + Sync)) -> Self {
        Self {
            publish,
            state: Mutex::default(),
        }
    }

    pub(super) fn build(publish: &'a (dyn Fn(String) + Sync)) -> Self {
        Self {
            publish,
            state: Mutex::new(State {
                build: Some(Default::default()),
                ..Default::default()
            }),
        }
    }

    pub(super) fn compose(publish: &'a (dyn Fn(String) + Sync)) -> Self {
        Self {
            publish,
            state: Mutex::new(State {
                compose: true,
                build: Some(Default::default()),
                ..Default::default()
            }),
        }
    }

    pub(super) fn feed(&self, partial: &mut Vec<u8>, bytes: &[u8]) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        for &byte in bytes {
            if matches!(byte, b'\n' | b'\r') {
                state.update(partial);
                partial.clear();
            } else if partial.len() < 2048 {
                partial.push(byte);
            }
        }
        if state
            .flushed
            .is_some_and(|t| t.elapsed() < Duration::from_millis(500))
        {
            return;
        }
        let snapshot = state.snapshot();
        if snapshot.is_empty() {
            return;
        }
        state.flushed = Some(Instant::now());
        drop(state);
        (self.publish)(snapshot);
    }
}

pub(crate) fn record_progress(db: &Database, task: i64, snapshot: String) {
    if let Err(e) = db.with_conn(|c| {
        c.execute(
            "UPDATE tasks SET output=?1 WHERE id=?2 AND status='running'",
            rusqlite::params![snapshot, task],
        )?;
        Ok(())
    }) {
        tracing::warn!("Docker progress {task}: {e}");
    }
}
